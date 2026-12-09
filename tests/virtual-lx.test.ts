import { describe, expect, it } from 'vitest';
import type { LxHost } from '../src/core/types.js';
import { mountVendorProvider, type VendorDefinition } from '../src/core/virtual-lx.js';

function createMockLxHost(): LxHost {
  return {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    env: 'mobile',
    version: '2.0.0',
    currentScriptInfo: {
      name: 'test-host',
      description: 'test',
      version: '1.0.0',
      author: 'test',
      homepage: '',
      rawScript: '',
    },
    on() {},
    send() {},
    request(_url, _opts, cb) {
      cb(new Error('network_disabled'), { statusCode: 0, headers: {}, body: '' }, '');
    },
    utils: {
      buffer: {
        from: () => new Uint8Array(),
        bufToString: () => '',
      },
      crypto: {
        md5: () => '0'.repeat(32),
        randomBytes: (n) => new Uint8Array(n),
        aesEncrypt: () => new Uint8Array(),
        rsaEncrypt: () => new Uint8Array(),
      },
      zlib: {
        inflate: async () => new Uint8Array(),
        deflate: async () => new Uint8Array(),
      },
    },
  };
}

describe('mountVendorProvider QuickJS compatibility', () => {
  it('mounts and resolves musicUrl when global setInterval/clearInterval are absent', async () => {
    const g = globalThis as Record<string, unknown>;
    const origSetInterval = g.setInterval;
    const origClearInterval = g.clearInterval;

    g.setInterval = undefined;
    g.clearInterval = undefined;

    try {
      let ticks = 0;
      const vendor: VendorDefinition = {
        id: 'interval-user',
        meta: {
          name: 'Interval User',
          description: 'test',
          version: '1.0.0',
          author: 'test',
          homepage: '',
          rawScript: '',
        },
        run(lx, gThis) {
          const si = gThis.setInterval as (cb: () => void, ms?: number) => number;
          const ci = gThis.clearInterval as (id?: number) => void;
          const timerId = si(() => {
            ticks += 1;
            if (ticks >= 2) {
              ci(timerId);
            }
          }, 5);

          lx.on(lx.EVENT_NAMES.request, async ({ info }) => {
            await new Promise((r) => setTimeout(r, 35));
            return `https://cdn.example.com/${info.musicInfo.songmid}-${ticks}.mp3`;
          });
          lx.send(lx.EVENT_NAMES.inited, {
            sources: {
              kw: ['128k', '320k'],
            },
          });
        },
      };

      const provider = await mountVendorProvider(vendor, createMockLxHost(), 500);
      expect(provider).not.toBeNull();
      expect(provider!.supports('kw', '128k')).toBe(true);

      const url = await provider!.resolveMusicUrl('kw', { songmid: 'abc' }, '128k');
      expect(url).toBe('https://cdn.example.com/abc-2.mp3');

      // Ensure clearInterval stopped further ticks
      await new Promise((r) => setTimeout(r, 25));
      expect(ticks).toBe(2);
    } finally {
      g.setInterval = origSetInterval;
      g.clearInterval = origClearInterval;
    }
  });
});
