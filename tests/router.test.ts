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

describe('SourceRouter', () => {
  it('follows `first` policy and automatically switches back to A once cooldown expires and A recovers', async () => {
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
      { now: () => now },
      cb,
    );

    // 1st playback: A fails with 502 (trips open), falls back to B
    const r1 = await router.resolve('wy', { songmid: '1' }, 'flac');
    expect(r1.providerId).toBe('B');
    expect(callLog).toEqual(['A', 'B']);

    // 2nd playback (different track) during cooldown: A is skipped in 0ms, B serves directly
    now += 2000;
    callLog.length = 0;
    const r2 = await router.resolve('wy', { songmid: '2' }, 'flac');
    expect(r2.providerId).toBe('B');
    expect(callLog).toEqual(['B']);

    // 3rd playback (different track) after cooldown expires and A recovers: half-open probe succeeds -> switches back to A
    now += 4000;
    aHealthy = true;
    callLog.length = 0;
    const r3 = await router.resolve('wy', { songmid: '3' }, 'flac');
    expect(r3.providerId).toBe('A');
    expect(callLog).toEqual(['A']);

    // Subsequent playback stays on A
    callLog.length = 0;
    const r4 = await router.resolve('wy', { songmid: '4' }, 'flac');
    expect(r4.providerId).toBe('A');
    expect(callLog).toEqual(['A']);
  });

  it('exhausts higher quality across all providers before downgrading quality', async () => {
    const order: string[] = [];
    const provA = makeProvider('A', { kw: ['flac', '128k'] }, async (_pf, q) => {
      order.push(`A:${q}`);
      if (q === 'flac') throw new Error('no_flac');
      return 'https://cdn.example.com/a-128.mp3';
    });
    const provB = makeProvider('B', { kw: ['flac', '128k'] }, async (_pf, q) => {
      order.push(`B:${q}`);
      return `https://cdn.example.com/b-${q}.flac`;
    });

    const router = new SourceRouter(
      [provA, provB],
      { ...emptyRoutes, kw: ['A', 'B'] },
      okLxRequest,
    );

    const res = await router.resolve('kw', { songmid: '1' }, 'flac');
    expect(res.providerId).toBe('B');
    expect(res.quality).toBe('flac');
    expect(order).toEqual(['A:flac', 'B:flac']);
  });

  it('downgrades quality when all providers fail requested tier', async () => {
    const order: string[] = [];
    const provA = makeProvider('A', { kw: ['flac', '128k'] }, async (_pf, q) => {
      order.push(`A:${q}`);
      if (q === 'flac') throw new Error('no_flac');
      return 'https://cdn.example.com/a-128.mp3';
    });

    const router = new SourceRouter(
      [provA],
      { ...emptyRoutes, kw: ['A'] },
      okLxRequest,
    );

    const res = await router.resolve('kw', { songmid: '1' }, 'flac');
    expect(res.quality).toBe('128k');
    expect(order).toEqual(['A:flac', 'A:128k']);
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

    // Must be inited synchronously before awaiting routerPromise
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

  it('does NOT trip circuit on TrackMiss (e.g. trial clip or missing song)', async () => {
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
      { enableHedge: false },
      cb,
    );

    // 1st song misses on A -> falls back to B, but A's circuit stays closed
    const r1 = await router.resolve('kw', { songmid: 'miss' }, 'flac');
    expect(r1.providerId).toBe('B');
    expect(cb.canAttempt('A', 'kw')).toBe('closed');

    // 2nd song hits A immediately without penalty
    songId = 'hit';
    const r2 = await router.resolve('kw', { songmid: 'hit' }, 'flac');
    expect(r2.providerId).toBe('A');
  });

  it('triggers hedged secondary provider when primary exceeds hedge threshold, and stays single-shot when fast', async () => {
    const calls: string[] = [];
    let primaryDelay = 10;

    const provA = makeProvider('A', { wy: ['flac'] }, async () => {
      calls.push('A');
      await new Promise((r) => setTimeout(r, primaryDelay));
      return 'https://cdn.example.com/a.flac';
    });
    const provB = makeProvider('B', { wy: ['flac'] }, async () => {
      calls.push('B');
      await new Promise((r) => setTimeout(r, 10));
      return 'https://cdn.example.com/b.flac';
    });

    const router = new SourceRouter(
      [provA, provB],
      { ...emptyRoutes, wy: ['A', 'B'] },
      okLxRequest,
      { defaultHedgeDelayMs: 60, enableHedge: true },
    );

    // Fast primary (10ms < 60ms) -> secondary B is never called
    const fast = await router.resolve('wy', { songmid: 'fast1' }, 'flac');
    expect(fast.providerId).toBe('A');
    expect(calls).toEqual(['A']);

    // Slow primary (180ms > 60ms) -> secondary B hedges and wins
    calls.length = 0;
    primaryDelay = 180;
    const hedged = await router.resolve('wy', { songmid: 'slow1' }, 'flac');
    expect(hedged.providerId).toBe('B');
    expect(calls).toEqual(['A', 'B']);
  });

  it('prunes high-quality attempts to top-K before stepping down to 128k', async () => {
    const order: string[] = [];
    const makeFailing = (id: string, quals: Quality[]) =>
      makeProvider(id, { tx: quals }, async (_pf, q) => {
        order.push(`${id}:${q}`);
        if (q === '128k' && id === 'P4') return 'https://cdn.example.com/p4-128.mp3';
        throw new Error('歌曲不存在');
      });

    const router = new SourceRouter(
      [
        makeFailing('P1', ['flac', '128k']),
        makeFailing('P2', ['flac', '128k']),
        makeFailing('P3', ['flac', '128k']),
        makeFailing('P4', ['flac', '128k']),
      ],
      { ...emptyRoutes, tx: ['P1', 'P2', 'P3', 'P4'] },
      okLxRequest,
      { highQualityTopK: 2, enableHedge: false },
    );

    const res = await router.resolve('tx', { songmid: 'prune1' }, 'flac');
    expect(res.providerId).toBe('P4');
    expect(res.quality).toBe('128k');
    // P3 and P4 must NOT be tried at flac because highQualityTopK = 2
    expect(order).toEqual(['P1:flac', 'P2:flac', 'P1:128k', 'P2:128k', 'P3:128k', 'P4:128k']);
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
      { enableHedge: false, cacheTtlMs: 60_000, now: () => now },
    );

    const firstPromise = router.resolve('kw', { songmid: 'song1' }, 'flac');
    const secondPromise = router.resolve('kw', { songmid: 'song2' }, 'flac');

    await expect(firstPromise).rejects.toThrow('superseded_by_newer_request');
    const r2 = await secondPromise;
    expect(r2.url).toBe('https://cdn.example.com/cached.flac');

    // Replay song2 within TTL -> cache hit, zero new provider calls
    const prevCalls = resolveCalls;
    now += 5000;
    const r2Replay = await router.resolve('kw', { songmid: 'song2' }, 'flac');
    expect(r2Replay.attempts[0]?.reason).toBe('cache_hit');
    expect(resolveCalls).toBe(prevCalls);
  });

  it('triggers all-open failsafe instead of throwing no eligible providers when all circuits are open', async () => {
    let now = 10_000;
    let bRecovered = false;
    const provA = makeProvider('A', { kg: ['flac'] }, async () => {
      throw new Error('http_502');
    });
    const provB = makeProvider('B', { kg: ['flac'] }, async () => {
      if (!bRecovered) throw new Error('http_502');
      return 'https://cdn.example.com/b-recovered.flac';
    });

    const cb = new CircuitBreaker({ backoffScheduleMs: [60_000] });
    // Pre-trip both providers at slightly different times so B expires earlier
    cb.recordFailure('B', 'kg', 'http_502', { now: 9_000 });
    cb.recordFailure('A', 'kg', 'http_502', { now: 9_500 });

    const router = new SourceRouter(
      [provA, provB],
      { ...emptyRoutes, kg: ['A', 'B'] },
      okLxRequest,
      { enableHedge: false, now: () => now },
      cb,
    );

    // Even with all circuits open, router must still probe instead of returning "no eligible providers"
    bRecovered = true;
    const res = await router.resolve('kg', { songmid: 'dj1' }, 'flac');
    expect(res.providerId).toBe('B');
    expect(cb.canAttempt('B', 'kg', now)).toBe('closed');
  });
});
