import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
import type { LxHost, LxRequestEvent, Platform, Quality } from '../src/core/types.js';

export interface LoadedBundle {
  bundle: string;
  initedElapsedMs: number | null;
  initedSources: Record<string, unknown> | null;
  preInitError: unknown;
  requestHandler: ((evt: LxRequestEvent) => Promise<string>) | null;
  dispose: () => void;
}

export interface SandboxOptions {
  onLog?: (msg: string) => void;
  capturePreInitRejection?: boolean;
  env?: 'desktop' | 'mobile';
  stubNetwork?: boolean;
}

/**
 * Loads the built single-file bundle inside a Node VM replicating LX Music
 * Desktop's strict pre-init `unhandledRejection` error guard or LX Music
 * Mobile's minimal QuickJS global environment.
 */
export function loadBundleInStrictSandbox(
  bundlePath: string,
  options: SandboxOptions = {},
): LoadedBundle {
  const bundle = fs.readFileSync(bundlePath, 'utf8');
  const envMode = options.env ?? 'desktop';
  const startedAt = Date.now();
  let initedElapsedMs: number | null = null;
  let initedSources: Record<string, unknown> | null = null;
  let requestHandler: ((evt: LxRequestEvent) => Promise<string>) | null = null;
  let preInitError: unknown = null;

  const mockLx: LxHost = {
    EVENT_NAMES: { inited: 'inited', request: 'request', updateAlert: 'updateAlert' },
    env: envMode,
    version: '2.0.0',
    currentScriptInfo: {
      name: 'LX Music Router',
      description: 'smoke-sandbox',
      version: 'test',
      author: 'CuminLo',
      homepage: '',
      rawScript: bundle,
    },
    on(ev, fn) {
      if (ev === 'request') {
        requestHandler = fn as (evt: LxRequestEvent) => Promise<string>;
      }
    },
    send(ev, data) {
      if (ev === 'inited') {
        initedElapsedMs = Date.now() - startedAt;
        initedSources = ((data as { sources?: Record<string, unknown> } | undefined)?.sources) ?? {};
      }
    },
    request(url, opts, cb) {
      const reqOpts = typeof opts === 'function' ? {} : opts || {};
      const callback = typeof opts === 'function' ? opts : cb;

      if (options.stubNetwork) {
        const timer = setTimeout(() => {
          callback(new Error('stub_net'), { statusCode: 0, headers: {}, body: '' }, '');
        }, 5);
        return () => clearTimeout(timer);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(Number(reqOpts.timeout) || 5000, 6000));
      const headers: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0',
        ...((reqOpts.headers as Record<string, string>) || {}),
      };
      let body: string | undefined;
      if (reqOpts.form && typeof reqOpts.form === 'object') {
        body = new URLSearchParams(reqOpts.form as Record<string, string>).toString();
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (reqOpts.body !== undefined) {
        body = typeof reqOpts.body === 'string' ? reqOpts.body : JSON.stringify(reqOpts.body);
        if (!headers['Content-Type'] && !headers['content-type']) {
          headers['Content-Type'] = 'application/json';
        }
      }

      fetch(url, {
        method: String(reqOpts.method || 'GET'),
        headers,
        body,
        redirect: reqOpts.follow_max === 0 ? 'manual' : 'follow',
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
      return () => controller.abort();
    },
    utils: {
      buffer: {
        from: (...a: unknown[]) => Buffer.from(...(a as [string])),
        bufToString: (b: unknown, f: string) => Buffer.from(b as Uint8Array).toString(f as BufferEncoding),
      },
      crypto: {
        md5: (s: string) => crypto.createHash('md5').update(s).digest('hex'),
        randomBytes: (n: number) => crypto.randomBytes(n),
        aesEncrypt: (b: unknown, m: string, k: unknown, iv: unknown) => {
          const cipher = crypto.createCipheriv(m, k as crypto.CipherKey, iv as crypto.BinaryLike);
          return Buffer.concat([cipher.update(b as Uint8Array), cipher.final()]);
        },
        rsaEncrypt: (b: unknown, k: string) =>
          crypto.publicEncrypt({ key: k, padding: crypto.constants.RSA_NO_PADDING }, b as Uint8Array),
      },
      zlib: {
        inflate: (b: unknown) => Promise.resolve(zlib.inflateSync(b as Uint8Array)),
        deflate: (b: unknown) => Promise.resolve(zlib.deflateSync(b as Uint8Array)),
      },
    },
  };

  let rejectionListener: ((reason: unknown) => void) | null = null;
  if (options.capturePreInitRejection !== false) {
    rejectionListener = (reason: unknown) => {
      if (!initedSources) {
        preInitError = reason;
      }
    };
    process.on('unhandledRejection', rejectionListener);
  }

  const noop = () => {};
  const sandbox: Record<string, unknown> = {
    console: {
      log: (...a: unknown[]) => options.onLog?.(a.map(String).join(' ')),
      warn: noop,
      error: noop,
      info: noop,
      debug: noop,
      group: noop,
      groupEnd: noop,
      groupCollapsed: noop,
      table: noop,
    },
    setTimeout,
    clearTimeout,
    Math,
    Date,
    JSON,
    RegExp,
    Error,
    Promise,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Map,
    Set,
    Uint8Array,
    lx: mockLx,
  };

  if (envMode === 'desktop') {
    Object.assign(sandbox, {
      setInterval,
      clearInterval,
      URL,
      URLSearchParams,
      Buffer,
      TextEncoder,
      TextDecoder,
      atob,
      btoa,
    });
  }

  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const ctx = vm.createContext(sandbox);
  if (envMode === 'mobile') {
    // Replicate LX Music Mobile's preload lock-down of eval / Function constructor
    vm.runInContext(
      `
      globalThis.eval = function() { throw new Error('eval is not available'); };
      const __proxyFn = new Proxy(Function.prototype.constructor, {
        apply() { throw new Error('Dynamic code execution is not allowed.'); },
        construct() { throw new Error('Dynamic code execution is not allowed.'); },
      });
      Object.defineProperty(Function.prototype, 'constructor', {
        value: __proxyFn,
        writable: false,
        configurable: false,
        enumerable: false,
      });
      globalThis.Function = __proxyFn;
      `,
      ctx,
      { timeout: 1000 },
    );
  }

  vm.runInContext(bundle, ctx, { timeout: 5000 });

  return {
    bundle,
    initedElapsedMs,
    initedSources,
    preInitError,
    requestHandler,
    dispose() {
      if (rejectionListener) {
        process.off('unhandledRejection', rejectionListener);
        rejectionListener = null;
      }
    },
  };
}

export type DebugTrackArgs = {
  platform: Platform;
  songId: string;
  quality: Quality;
  interval?: string;
  hash?: string;
};
