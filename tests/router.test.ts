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

    // 2nd playback during cooldown: A is skipped in 0ms, B serves directly
    now += 2000;
    callLog.length = 0;
    const r2 = await router.resolve('wy', { songmid: '1' }, 'flac');
    expect(r2.providerId).toBe('B');
    expect(callLog).toEqual(['B']);

    // 3rd playback after cooldown expires and A recovers: half-open probe succeeds -> switches back to A
    now += 4000;
    aHealthy = true;
    callLog.length = 0;
    const r3 = await router.resolve('wy', { songmid: '1' }, 'flac');
    expect(r3.providerId).toBe('A');
    expect(callLog).toEqual(['A']);

    // Subsequent playback stays on A
    callLog.length = 0;
    const r4 = await router.resolve('wy', { songmid: '1' }, 'flac');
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
});
