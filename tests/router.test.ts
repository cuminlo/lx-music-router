import { describe, expect, it } from 'vitest';
import { CircuitBreaker } from '../src/core/circuit-breaker.js';
import { SourceRouter } from '../src/core/router.js';
import type { LxHost, LxRequestEvent, LxRequestFn, Platform, Provider, Quality, RouteTable } from '../src/core/types.js';
import { mountVendorProvider, type VendorDefinition } from '../src/core/virtual-lx.js';
import { bootstrapRouter } from '../src/index.js';

function makeProvider(
  id: string,
  qualitiesByPlatform: Partial<Record<Platform, Quality[]>>,
  resolver: (pf: Platform, quality: Quality) => Promise<string>,
): Provider {
  return {
    id,
    name: id,
    version: '1.0.0',
    supports: (pf, q) => Boolean(qualitiesByPlatform[pf]?.includes(q)),
    getSupportedQualities: (pf) => qualitiesByPlatform[pf] || [],
    resolveMusicUrl: (pf, _info, q) => resolver(pf, q),
  };
}

const okLxRequest: LxRequestFn = (_url, _opts, cb) => {
  cb(null, { statusCode: 200, headers: { 'content-length': '4500000' }, body: '' });
};

const emptyRoutes: RouteTable = { kw: [], kg: [], tx: [], wy: [], mg: [] };

describe('SourceRouter (v3.0.0 Playability-First Batch Race)', () => {
  it('switches back to pinned primary A once cooldown expires and A recovers', async () => {
    let now = 10_000;
    let aHealthy = false;
    const callLog: string[] = [];

    const provA = makeProvider('A', { wy: ['flac', '128k'] }, async () => {
      callLog.push('A');
      if (!aHealthy) throw new Error('http_502');
      return 'https://cdn.example.com/a.flac';
    });
    const provB = makeProvider('B', { wy: ['flac', '128k'] }, async () => {
      callLog.push('B');
      return 'https://cdn.example.com/b.flac';
    });

    const cb = new CircuitBreaker({ backoffScheduleMs: [5000, 10000] });
    const router = new SourceRouter(
      [provA, provB],
      { ...emptyRoutes, wy: ['A', 'B'] },
      okLxRequest,
      { batchSize: 1, graceWindowMs: 0, pinnedByPlatform: { wy: ['A'] }, now: () => now },
      cb,
    );

    const r1 = await router.resolve('wy', { songmid: '1' }, 'flac');
    expect(r1.providerId).toBe('B');
    expect(callLog).toEqual(['A', 'B']);

    now += 2000;
    callLog.length = 0;
    const r2 = await router.resolve('wy', { songmid: '2' }, 'flac');
    expect(r2.providerId).toBe('B');
    expect(callLog).toEqual(['B']);

    now += 4000;
    aHealthy = true;
    callLog.length = 0;
    const r3 = await router.resolve('wy', { songmid: '3' }, 'flac');
    expect(r3.providerId).toBe('A');
    expect(callLog).toEqual(['A']);
  });

  it('races providers in batches of 2 and only touches batch 2 when batch 1 fails', async () => {
    const calls: string[] = [];
    const make = (id: string, ok: boolean) =>
      makeProvider(id, { kw: ['flac'] }, async () => {
        calls.push(id);
        if (!ok) throw new Error('歌曲不存在');
        return `https://cdn.example.com/${id}.flac`;
      });

    const router = new SourceRouter(
      [make('P1', false), make('P2', false), make('P3', true), make('P4', true)],
      { ...emptyRoutes, kw: ['P1', 'P2', 'P3', 'P4'] },
      okLxRequest,
      { batchSize: 2, graceWindowMs: 200 },
    );

    const res = await router.resolve('kw', { songmid: 'b1' }, 'flac');
    expect(['P3', 'P4']).toContain(res.providerId);
    expect(calls.slice(0, 2).sort()).toEqual(['P1', 'P2']);
    expect(calls.slice(2).sort()).toEqual(['P3', 'P4']);
  });

  it('applies 500ms quality grace window: upgrades when lossless arrives in time, plays 128k when window expires', async () => {
    let losslessDelay = 30;
    const provLossless = makeProvider('HL', { tx: ['flac'] }, async () => {
      await new Promise((r) => setTimeout(r, losslessDelay));
      return 'https://cdn.example.com/hl.flac';
    });
    const prov128 = makeProvider('LQ', { tx: ['128k'] }, async () => {
      await new Promise((r) => setTimeout(r, 10));
      return 'https://cdn.example.com/lq.mp3';
    });

    const router = new SourceRouter(
      [provLossless, prov128],
      { ...emptyRoutes, tx: ['HL', 'LQ'] },
      okLxRequest,
      { batchSize: 2, graceWindowMs: 120, batchTimeoutMs: 1000 },
    );

    // 128k arrives at 10ms, flac arrives at 30ms (< 120ms grace window) -> upgrades to flac!
    const rUpgraded = await router.resolve('tx', { songmid: 'g1' }, 'flac');
    expect(rUpgraded.providerId).toBe('HL');
    expect(rUpgraded.quality).toBe('flac');

    // 128k arrives at 10ms, flac takes 300ms (> 120ms grace window) -> returns 128k promptly!
    losslessDelay = 300;
    const rFast128 = await router.resolve('tx', { songmid: 'g2' }, 'flac');
    expect(rFast128.providerId).toBe('LQ');
    expect(rFast128.quality).toBe('128k');
  });

  it('returns immediately with zero wait when requested lossless arrives first', async () => {
    const provLossless = makeProvider('HL', { kw: ['flac'] }, async () => 'https://cdn.example.com/hl.flac');
    const provSlow128 = makeProvider('LQ', { kw: ['128k'] }, async () => {
      await new Promise((r) => setTimeout(r, 400));
      return 'https://cdn.example.com/lq.mp3';
    });

    const router = new SourceRouter(
      [provLossless, provSlow128],
      { ...emptyRoutes, kw: ['HL', 'LQ'] },
      okLxRequest,
      { batchSize: 2, graceWindowMs: 500 },
    );

    const t0 = Date.now();
    const res = await router.resolve('kw', { songmid: 'fast_flac' }, 'flac');
    expect(res.quality).toBe('flac');
    expect(Date.now() - t0).toBeLessThan(150);
  });

  it('falls back to 128k inside the same batch when flac returns TrackMiss', async () => {
    const provA = makeProvider('A', { kw: ['flac', '128k'] }, async (_pf, q) => {
      if (q === 'flac') throw new Error('歌曲不存在');
      return 'https://cdn.example.com/a-128.mp3';
    });

    const cb = new CircuitBreaker();
    const router = new SourceRouter(
      [provA],
      { ...emptyRoutes, kw: ['A'] },
      okLxRequest,
      { batchSize: 2 },
      cb,
    );

    const res = await router.resolve('kw', { songmid: 'miss_hq' }, 'flac');
    expect(res.providerId).toBe('A');
    expect(res.quality).toBe('128k');
    expect(cb.canAttempt('A', 'kw')).toBe('closed');
  });

  it('does NOT trip circuit on TrackMiss across tracks', async () => {
    let songId = 'miss';
    const provA = makeProvider('A', { kw: ['flac'] }, async () => {
      if (songId === 'miss') throw new Error('歌曲不存在');
      return 'https://cdn.example.com/a-hit.flac';
    });
    const provB = makeProvider('B', { kw: ['flac'] }, async () => 'https://cdn.example.com/b.flac');

    const cb = new CircuitBreaker();
    const router = new SourceRouter(
      [provA, provB],
      { ...emptyRoutes, kw: ['A', 'B'] },
      okLxRequest,
      { batchSize: 1 },
      cb,
    );

    const r1 = await router.resolve('kw', { songmid: 'miss' }, 'flac');
    expect(r1.providerId).toBe('B');
    expect(cb.canAttempt('A', 'kw')).toBe('closed');

    songId = 'hit';
    const r2 = await router.resolve('kw', { songmid: 'hit' }, 'flac');
    expect(r2.providerId).toBe('A');
  });

  it('mounts vendor via Virtual LX Host with isolated console/currentScriptInfo', async () => {
    const vendor: VendorDefinition = {
      id: 'mock-vendor',
      meta: {
        name: 'MockVendor',
        description: 'test',
        version: '1.0.0',
        author: 'tester',
        homepage: '',
        rawScript: '/* mock */',
      },
      run(lx, _g, _w, _s, con) {
        con.group('init');
        con.groupEnd();
        lx.on(lx.EVENT_NAMES.request, async ({ source, info }) => {
          return `https://cdn.example.com/${source}/${info.musicInfo.songmid}/${info.type}.mp3`;
        });
        lx.send(lx.EVENT_NAMES.inited, {
          sources: {
            wy: { type: 'music', actions: ['musicUrl'], qualitys: ['128k', 'flac'] },
          },
        });
      },
    };

    const realLx: LxHost = {
      EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
      env: 'desktop',
      version: '2.0.0',
      currentScriptInfo: { name: 'host', description: '', version: '1', author: '', homepage: '', rawScript: '' },
      on() {},
      send() {},
      request: okLxRequest,
      utils: {
        buffer: { from: () => new Uint8Array(), bufToString: () => '' },
        crypto: { aesEncrypt: () => new Uint8Array(), md5: () => '', randomBytes: () => new Uint8Array(), rsaEncrypt: () => new Uint8Array() },
        zlib: { inflate: async (b) => b, deflate: async (b) => b },
      },
    };

    const mounted = await mountVendorProvider(vendor, realLx);
    expect(mounted).not.toBeNull();
    expect(mounted?.supports('wy', 'flac')).toBe(true);
    expect(mounted?.supports('kw', '128k')).toBe(false);
    const url = await mounted!.resolveMusicUrl('wy', { songId: '42' }, 'flac');
    expect(url).toBe('https://cdn.example.com/wy/42/flac.mp3');
  });

  it('sends inited synchronously before slow or crashing vendors finish mounting', async () => {
    let initedCount = 0;
    let reqHandler: ((evt: LxRequestEvent) => Promise<unknown> | unknown) | null = null;

    const realLx: LxHost = {
      EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
      env: 'desktop',
      version: '2.0.0',
      currentScriptInfo: { name: 'host', description: '', version: '1', author: '', homepage: '', rawScript: '' },
      on(ev, fn) {
        if (ev === 'request') reqHandler = fn;
      },
      send(ev) {
        if (ev === 'inited') initedCount += 1;
      },
      request: okLxRequest,
      utils: {
        buffer: { from: () => new Uint8Array(), bufToString: () => '' },
        crypto: { aesEncrypt: () => new Uint8Array(), md5: () => '', randomBytes: () => new Uint8Array(), rsaEncrypt: () => new Uint8Array() },
        zlib: { inflate: async (b) => b, deflate: async (b) => b },
      },
    };

    const crashingVendor: VendorDefinition = {
      id: 'crash',
      meta: { name: 'Crash', description: '', version: '1', author: '', homepage: '', rawScript: '' },
      run() {
        throw new Error('vendor boom');
      },
    };

    const delayedGoodVendor: VendorDefinition = {
      id: 'good',
      meta: { name: 'Good', description: '', version: '1', author: '', homepage: '', rawScript: '' },
      run(lx) {
        setTimeout(() => {
          lx.on(lx.EVENT_NAMES.request, async () => 'https://cdn.example.com/ok.mp3');
          lx.send(lx.EVENT_NAMES.inited, { sources: { kw: ['128k'] } });
        }, 30);
      },
    };

    const routerPromise = bootstrapRouter(realLx, [crashingVendor, delayedGoodVendor], {
      ...emptyRoutes,
      kw: ['crash', 'good'],
    });

    expect(initedCount).toBe(1);
    expect(reqHandler).not.toBeNull();

    await routerPromise;
    const resolved = await reqHandler!({
      source: 'kw',
      action: 'musicUrl',
      info: { type: '128k', musicInfo: { songmid: '1' } },
    });
    expect(resolved).toBe('https://cdn.example.com/ok.mp3');
  });

  it('cancels superseded request when user skips rapidly and serves replays from TTL cache', async () => {
    const provA = makeProvider('A', { kw: ['flac'] }, async () => {
      await new Promise((r) => setTimeout(r, 80));
      return 'https://cdn.example.com/cached.flac';
    });

    let now = 10_000;
    let resolveCalls = 0;
    const countingA: Provider = {
      ...provA,
      resolveMusicUrl: async (pf, info, q) => {
        resolveCalls += 1;
        return provA.resolveMusicUrl(pf, info, q);
      },
    };

    const router = new SourceRouter(
      [countingA],
      { ...emptyRoutes, kw: ['A'] },
      okLxRequest,
      { batchSize: 1, cacheTtlMs: 60_000, now: () => now },
    );

    const firstPromise = router.resolve('kw', { songmid: 'song1' }, 'flac');
    const secondPromise = router.resolve('kw', { songmid: 'song2' }, 'flac');

    await expect(firstPromise).rejects.toThrow('superseded_by_newer_request');
    const r2 = await secondPromise;
    expect(r2.url).toBe('https://cdn.example.com/cached.flac');

    const prevCalls = resolveCalls;
    now += 5000;
    const r2Replay = await router.resolve('kw', { songmid: 'song2' }, 'flac');
    expect(r2Replay.attempts[0]?.reason).toBe('cache_hit');
    expect(resolveCalls).toBe(prevCalls);
  });

  it('triggers all-open failsafe instead of throwing no eligible providers when all circuits are open', async () => {
    const now = 10_000;
    let bRecovered = false;
    const provA = makeProvider('A', { kg: ['flac'] }, async () => {
      throw new Error('http_502');
    });
    const provB = makeProvider('B', { kg: ['flac'] }, async () => {
      if (!bRecovered) throw new Error('http_502');
      return 'https://cdn.example.com/b-recovered.flac';
    });

    const cb = new CircuitBreaker({ backoffScheduleMs: [60_000] });
    cb.recordFailure('B', 'kg', 'http_502', { now: 9_000 });
    cb.recordFailure('A', 'kg', 'http_502', { now: 9_500 });

    const router = new SourceRouter(
      [provA, provB],
      { ...emptyRoutes, kg: ['A', 'B'] },
      okLxRequest,
      { batchSize: 1, now: () => now },
      cb,
    );

    bRecovered = true;
    const res = await router.resolve('kg', { songmid: 'dj1' }, 'flac');
    expect(res.providerId).toBe('B');
    expect(cb.canAttempt('B', 'kg', now)).toBe('closed');
  });

  it('races complementary qualities within a batch (slot 0 requests flac, slot 1 requests 320k fallback)', async () => {
    const requested: string[] = [];
    const provA = makeProvider('A', { kg: ['flac', '320k', '128k'] }, async (_pf, q) => {
      requested.push(`A:${q}`);
      // Slot 0 lossless hangs beyond batchTimeout
      await new Promise((r) => setTimeout(r, 400));
      return 'https://cdn.example.com/a.flac';
    });
    const provB = makeProvider('B', { kg: ['flac', '320k', '128k'] }, async (_pf, q) => {
      requested.push(`B:${q}`);
      return `https://cdn.example.com/b-${q}.mp3`;
    });

    const router = new SourceRouter(
      [provA, provB],
      { ...emptyRoutes, kg: ['A', 'B'] },
      okLxRequest,
      { batchSize: 2, batchTimeoutMs: 180, graceWindowMs: 50 },
    );

    const res = await router.resolve('kg', { songmid: 'comp1' }, 'flac');
    expect(res.providerId).toBe('B');
    expect(res.quality).toBe('320k');
    expect(requested).toEqual(['A:flac', 'B:320k']);
  });
});
