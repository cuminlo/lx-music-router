import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { buildRouteTable } from '../src/core/scoring.js';
import {
  PLATFORMS,
  type LxHost,
  type MusicInfo,
  type Platform,
  type ProbeMetrics,
  type Quality,
  type RouteManifest,
} from '../src/core/types.js';
import { mountVendorProvider, type VendorDefinition } from '../src/core/virtual-lx.js';
import { verifyPlayableUrl } from '../src/core/verifier.js';

interface RegistryEntry {
  id: string;
  name: string;
  file: string;
  enabled: boolean;
  pin?: Partial<Record<Platform, number>>;
  disablePlatforms?: Platform[];
}

interface Registry {
  providers: RegistryEntry[];
}

/**
 * Public multi-platform benchmark tracks (hot, copyrighted, and classic tracks).
 * Each platform provides two distinct tracks so single-song quirks do not skew scoring.
 */
const BENCHMARK_SONGS: Record<Platform, MusicInfo[]> = {
  kw: [
    { id: 'kw_481354233', songmid: '481354233', songId: '481354233', name: '风月吻眉梢', singer: '礼越', source: 'kw' },
    { id: 'kw_228908', songmid: '228908', songId: '228908', name: '有何不可', singer: '许嵩', source: 'kw' },
  ],
  kg: [
    {
      id: '564936418_034B1ADB8CD99BF46BAE2925E15F0037',
      songmid: 564936418,
      songId: 564936418,
      hash: '034B1ADB8CD99BF46BAE2925E15F0037',
      name: 'Just Glow',
      singer: '玉芬',
      source: 'kg',
    },
    {
      id: '551961717_A5DE42BF80A415460B2AA352F5C6E90C',
      songmid: 551961717,
      songId: 551961717,
      hash: 'A5DE42BF80A415460B2AA352F5C6E90C',
      name: '七里香',
      singer: '周杰伦',
      source: 'kg',
    },
  ],
  tx: [
    { id: 398923664, songmid: '004E81Oo4Z1C5s', songId: '004E81Oo4Z1C5s', strMediaMid: '004E81Oo4Z1C5s', name: '精卫 (国风版)', singer: 'JohnyP', source: 'tx' },
    { id: 97773, songmid: '0039MnYb0qxYhV', songId: '0039MnYb0qxYhV', strMediaMid: '0039MnYb0qxYhV', name: '晴天', singer: '周杰伦', source: 'tx' },
  ],
  wy: [
    { id: 'wy_2072199627', songmid: 2072199627, songId: 2072199627, name: '精卫（抖音版）', singer: '不易', source: 'wy' },
    { id: 'wy_186016', songmid: 186016, songId: 186016, name: '晴天', singer: '周杰伦', source: 'wy' },
  ],
  mg: [
    { id: 'mg_1002730231', songmid: '1002730231', songId: '1002730231', copyrightId: '6005660CB95', name: 'Memories', singer: 'Shawn Mendes', source: 'mg' },
    { id: 'mg_1000018574', songmid: '1000018574', songId: '1000018574', copyrightId: '60054701934', name: '七里香', singer: '周杰伦', source: 'mg' },
  ],
};

function createNodeLxHost(): LxHost {
  return {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    env: 'desktop',
    version: '2.0.0',
    currentScriptInfo: { name: 'benchmark', description: '', version: '1.0.0', author: '', homepage: '', rawScript: '' },
    on() {},
    send() {},
    request(url, opts, cb) {
      const options = typeof opts === 'function' ? {} : opts || {};
      const callback = typeof opts === 'function' ? opts : cb;
      const timeoutMs = Math.min(Number(options.timeout) || 5000, 6000);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const headers: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0',
        ...((options.headers as Record<string, string>) || {}),
      };
      let body: string | undefined;
      if (options.form && typeof options.form === 'object') {
        body = new URLSearchParams(options.form as Record<string, string>).toString();
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (options.body !== undefined) {
        body = typeof options.body === 'string' ? options.body : JSON.stringify(options.body);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      }

      fetch(url, {
        method: String(options.method || 'GET'),
        headers,
        body,
        redirect: options.follow_max === 0 ? 'manual' : 'follow',
        signal: controller.signal,
      })
        .then(async (r) => {
          clearTimeout(timer);
          const text = await r.text();
          let parsed: unknown = text;
          try {
            parsed = JSON.parse(text);
          } catch {
            // keep text
          }
          callback(
            null,
            { statusCode: r.status, headers: Object.fromEntries(r.headers.entries()), body: parsed },
            parsed,
          );
        })
        .catch((err) => {
          clearTimeout(timer);
          callback(err instanceof Error ? err : new Error(String(err)), { statusCode: 0, headers: {}, body: '' }, '');
        });
    },
    utils: {
      buffer: {
        from: (...a: unknown[]) => Buffer.from(...(a as [string])),
        bufToString: (b: unknown, f: string) => Buffer.from(b as Uint8Array).toString(f as BufferEncoding),
      },
      crypto: {
        md5: (s: string) => crypto.createHash('md5').update(s).digest('hex'),
        randomBytes: (n: number) => crypto.randomBytes(n),
        aesEncrypt: (buf: unknown, mode: string, key: unknown, iv: unknown) => {
          const cipher = crypto.createCipheriv(mode, key as crypto.CipherKey, iv as crypto.BinaryLike);
          return Buffer.concat([cipher.update(buf as Uint8Array), cipher.final()]);
        },
        rsaEncrypt: (buf: unknown, key: string) =>
          crypto.publicEncrypt({ key, padding: crypto.constants.RSA_NO_PADDING }, buf as Uint8Array),
      },
      zlib: {
        inflate: (b: unknown) => Promise.resolve(zlib.inflateSync(b as Uint8Array)),
        deflate: (b: unknown) => Promise.resolve(zlib.deflateSync(b as Uint8Array)),
      },
    },
  };
}

function parseMeta(raw: string, fallbackName: string) {
  const getTag = (tag: string) => {
    const m = raw.match(new RegExp(`@${tag}\\s+([^\\r\\n]*)`));
    return m ? m[1].trim() : '';
  };
  return {
    name: getTag('name') || fallbackName,
    description: getTag('description'),
    version: getTag('version') || '1.0.0',
    author: getTag('author'),
    homepage: getTag('homepage'),
    rawScript: raw,
  };
}

function loadVendorDefinition(entry: RegistryEntry, raw: string): VendorDefinition {
  return {
    id: entry.id,
    meta: parseMeta(raw, entry.name),
    run(lx, gt, win, selfObj, con) {
      const ctx: Record<string, unknown> = { ...gt, lx, console: con };
      ctx.globalThis = ctx;
      ctx.window = ctx;
      ctx.self = ctx;
      void win;
      void selfObj;
      vm.runInNewContext(raw, ctx, { timeout: 3000 });
    },
  };
}

async function main(): Promise<void> {
  process.on('uncaughtException', () => {});
  process.on('unhandledRejection', () => {});

  const root = process.cwd();
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'sources/registry.json'), 'utf8')) as Registry;
  const manifestPath = path.join(root, 'dist/providers.json');
  const prevScores = new Map<string, number>();

  if (fs.existsSync(manifestPath)) {
    try {
      const prev = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<RouteManifest>;
      for (const pf of PLATFORMS) {
        for (const s of prev.scores?.[pf] || []) {
          prevScores.set(`${s.providerId}:${pf}`, s.successRate);
        }
      }
    } catch {
      // ignore
    }
  }

  const host = createNodeLxHost();
  const allMetrics: ProbeMetrics[] = [];
  const detailLines: string[] = [];

  async function probeSingleProvider(entry: RegistryEntry): Promise<void> {
    if (!entry.enabled) return;
    const vendorPath = path.join(root, entry.file);
    if (!fs.existsSync(vendorPath)) return;

    const raw = fs.readFileSync(vendorPath, 'utf8');
    const provider = await mountVendorProvider(loadVendorDefinition(entry, raw), host, 5000);
    if (!provider) {
      console.warn(`[bench] init failed for ${entry.id}`);
      return;
    }

    const rowCells: string[] = [];
    for (const pf of PLATFORMS) {
      const quals = provider.getSupportedQualities(pf);
      if (quals.length === 0 || entry.disablePlatforms?.includes(pf)) {
        rowCells.push('-');
        continue;
      }

      const songs = BENCHMARK_SONGS[pf];
      let successCount = 0;
      let highQualityCount = 0;
      const latencies: number[] = [];
      let lastOutcome = '';

      for (const song of songs) {
        const preferredQ: Quality = quals.includes('flac')
          ? 'flac'
          : quals.includes('320k')
            ? '320k'
            : quals[0];

        const attemptOrder: Quality[] = preferredQ !== '128k' && quals.includes('128k')
          ? [preferredQ, '128k']
          : [preferredQ];

        let songOk = false;
        for (const q of attemptOrder) {
          const t0 = Date.now();
          try {
            const url = await Promise.race([
              provider.resolveMusicUrl(pf, song, q),
              new Promise<string>((_, rej) => setTimeout(() => rej(new Error('timeout')), 3500)),
            ]);
            const v = await verifyPlayableUrl(url, host.request, { timeoutMs: 2000, minAudioBytes: 500_000 });
            const ms = Date.now() - t0;
            if (v.valid) {
              successCount += 1;
              if (q === 'flac' || q === 'flac24bit' || q === '320k' || q === 'hires' || q === 'master') {
                highQualityCount += 1;
              }
              latencies.push(ms);
              lastOutcome = `${q} (${ms}ms)`;
              songOk = true;
              break;
            }
            lastOutcome = v.reason;
          } catch (err) {
            lastOutcome = err instanceof Error ? err.message : String(err);
          }
        }
        if (!songOk && latencies.length === 0) {
          lastOutcome = lastOutcome.slice(0, 28);
        }
      }

      const currentRate = successCount / songs.length;
      const prevRate = prevScores.get(`${entry.id}:${pf}`);
      const stabilityRate = prevRate !== undefined ? (prevRate + currentRate) / 2 : currentRate;

      allMetrics.push({
        providerId: entry.id,
        platform: pf,
        successCount,
        totalAttempts: songs.length,
        highQualityCount,
        latenciesMs: latencies,
        stabilityRate,
        pinnedRank: entry.pin?.[pf],
      });

      rowCells.push(successCount > 0 ? `✅ ${successCount}/${songs.length} ${lastOutcome}` : `❌ ${lastOutcome}`);
    }

    detailLines.push(`| ${entry.name} (\`${entry.id}\`) | ${rowCells.join(' | ')} |`);
    console.log(`[bench] ${entry.id}: ${rowCells.join(' | ')}`);
  }

  await Promise.all(registry.providers.map((entry) => probeSingleProvider(entry)));

  const { routes, scores } = buildRouteTable(allMetrics);
  const manifest: RouteManifest = {
    version: 1,
    updatedAt: new Date().toISOString(),
    routes,
    scores,
  };

  fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');

  const md = `# Benchmark Report

Generated at: \`${manifest.updatedAt}\`

## Per-Platform Priority Routes (\`first\` Order)

| Platform | Priority Chain |
|---|---|
${PLATFORMS.map((pf) => `| \`${pf}\` | ${routes[pf].map((id, i) => `${i + 1}. \`${id}\``).join(' → ') || '-'} |`).join('\n')}

## Live Probe Matrix

| Provider | kw | kg | tx | wy | mg |
|---|---|---|---|---|---|
${detailLines.join('\n')}
`;

  fs.writeFileSync(path.join(root, 'BENCHMARK.md'), md, 'utf8');
  console.log('[bench] updated dist/providers.json and BENCHMARK.md');
  process.exit(0);
}

void main();
