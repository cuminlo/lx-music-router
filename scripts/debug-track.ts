import path from 'node:path';
import type { Platform, Quality } from '../src/core/types.js';
import { loadBundleInStrictSandbox } from './lx-sandbox.js';

async function main(): Promise<void> {
  const [, , rawPlatform, songId, rawQuality = 'flac', interval, hash] = process.argv;
  if (!rawPlatform || !songId) {
    console.error('Usage: npm run debug-track -- <kw|kg|tx|wy|mg> <songId> [quality=flac] [interval] [hash]');
    process.exit(1);
  }

  const platform = rawPlatform as Platform;
  const quality = rawQuality as Quality;
  const bundlePath = path.join(process.cwd(), 'dist/lx-music-router.js');

  const loaded = loadBundleInStrictSandbox(bundlePath, {
    onLog: (msg) => console.log('[router-log]', msg),
  });

  if (!loaded.requestHandler) {
    throw new Error('Request handler was not registered');
  }

  const musicInfo = {
    id: `${platform}_${songId}`,
    songId,
    songmid: songId,
    strMediaMid: songId,
    hash: hash || (platform === 'kg' ? songId : undefined),
    name: `${platform}_${songId}`,
    interval,
  };

  console.log(`[debug-track] Resolving ${platform} ${songId} (${quality}${interval ? `, ${interval}` : ''})...`);
  const t0 = Date.now();
  const url = await loaded.requestHandler({
    source: platform,
    action: 'musicUrl',
    info: { type: quality, musicInfo },
  });
  console.log(`[debug-track] Resolved in ${Date.now() - t0}ms -> ${url}`);

  try {
    const head = await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    });
    console.log(
      `[debug-track] HEAD check: HTTP ${head.status} | Content-Type=${head.headers.get('content-type')} | Content-Length=${head.headers.get('content-length')}`,
    );
  } catch (err) {
    console.log('[debug-track] HEAD check error:', err instanceof Error ? err.message : err);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error('[debug-track] Failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
