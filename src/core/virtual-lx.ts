import {
  QUALITY_ORDER,
  type LxHost,
  type LxRequestEvent,
  type LxScriptInfo,
  type MusicInfo,
  type Platform,
  type Provider,
  type Quality,
} from './types.js';

export type VendorBootstrapFn = (
  lx: LxHost,
  globalThis: Record<string, unknown>,
  window: Record<string, unknown>,
  self: Record<string, unknown>,
  console: Console,
) => void;

export interface VendorDefinition {
  id: string;
  meta: LxScriptInfo;
  run: VendorBootstrapFn;
}

const VALID_QUALITIES = new Set<string>(QUALITY_ORDER);

function normalizeQualities(rawConfig: unknown): Quality[] {
  let candidates: string[] = [];
  if (Array.isArray(rawConfig)) {
    candidates = rawConfig.map(String);
  } else if (rawConfig && typeof rawConfig === 'object') {
    const obj = rawConfig as Record<string, unknown>;
    if (Array.isArray(obj.qualitys)) {
      candidates = obj.qualitys.map(String);
    } else {
      candidates = Object.keys(obj);
    }
  }
  return candidates.filter((q): q is Quality => VALID_QUALITIES.has(q));
}

function createSilentConsole(): Console {
  const noop = () => {};
  return {
    log: noop,
    warn: noop,
    error: noop,
    info: noop,
    debug: noop,
    trace: noop,
    dir: noop,
    dirxml: noop,
    table: noop,
    count: noop,
    countReset: noop,
    group: noop,
    groupCollapsed: noop,
    groupEnd: noop,
    time: noop,
    timeLog: noop,
    timeEnd: noop,
    assert: noop,
    clear: noop,
  } as unknown as Console;
}

function createIntervalPolyfill(
  setTimeoutFn: typeof setTimeout,
  clearTimeoutFn: typeof clearTimeout,
): {
  setIntervalFn: (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => number;
  clearIntervalFn: (id?: number) => void;
} {
  let nextId = 1;
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  const setIntervalFn = (
    callback: (...args: unknown[]) => void,
    delay = 0,
    ...args: unknown[]
  ): number => {
    const id = nextId++;
    const ms = typeof delay === 'number' && Number.isFinite(delay) && delay > 0 ? delay : 0;
    const schedule = () => {
      const handle = setTimeoutFn(() => {
        if (!timers.has(id)) return;
        try {
          callback(...args);
        } finally {
          if (timers.has(id)) {
            schedule();
          }
        }
      }, ms);
      timers.set(id, handle);
    };
    schedule();
    return id;
  };

  const clearIntervalFn = (id?: number): void => {
    if (typeof id !== 'number') return;
    const handle = timers.get(id);
    if (handle !== undefined) {
      timers.delete(id);
      clearTimeoutFn(handle);
    }
  };

  return { setIntervalFn, clearIntervalFn };
}

function resolveSandboxTimers(): {
  setTimeoutFn: typeof setTimeout | undefined;
  clearTimeoutFn: typeof clearTimeout | undefined;
  setIntervalFn: unknown;
  clearIntervalFn: unknown;
} {
  const setTimeoutFn = typeof setTimeout !== 'undefined' ? setTimeout : undefined;
  const clearTimeoutFn = typeof clearTimeout !== 'undefined' ? clearTimeout : undefined;

  if (typeof setInterval !== 'undefined' && typeof clearInterval !== 'undefined') {
    return {
      setTimeoutFn,
      clearTimeoutFn,
      setIntervalFn: setInterval,
      clearIntervalFn: clearInterval,
    };
  }

  if (setTimeoutFn && clearTimeoutFn) {
    const polyfill = createIntervalPolyfill(setTimeoutFn, clearTimeoutFn);
    return {
      setTimeoutFn,
      clearTimeoutFn,
      setIntervalFn: polyfill.setIntervalFn,
      clearIntervalFn: polyfill.clearIntervalFn,
    };
  }

  return {
    setTimeoutFn,
    clearTimeoutFn,
    setIntervalFn: undefined,
    clearIntervalFn: undefined,
  };
}

function createIsolatedGlobal(lx: LxHost, silentConsole: Console): Record<string, unknown> {
  const timers = resolveSandboxTimers();
  const sandbox: Record<string, unknown> = {
    console: silentConsole,
    lx,
    setTimeout: timers.setTimeoutFn,
    clearTimeout: timers.clearTimeoutFn,
    setInterval: timers.setIntervalFn,
    clearInterval: timers.clearIntervalFn,
    URL: typeof URL !== 'undefined' ? URL : undefined,
    URLSearchParams: typeof URLSearchParams !== 'undefined' ? URLSearchParams : undefined,
    TextEncoder: typeof TextEncoder !== 'undefined' ? TextEncoder : undefined,
    TextDecoder: typeof TextDecoder !== 'undefined' ? TextDecoder : undefined,
    atob: typeof atob !== 'undefined' ? atob : undefined,
    btoa: typeof btoa !== 'undefined' ? btoa : undefined,
    Buffer: typeof Buffer !== 'undefined' ? Buffer : undefined,
    Math,
    Date,
    JSON,
    RegExp,
    Error,
    TypeError,
    RangeError,
    Promise,
    Object,
    Array,
    String,
    Number,
    Boolean,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Uint8Array,
    Int32Array,
    ArrayBuffer,
    DataView,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    encodeURI,
    decodeURI,
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  return sandbox;
}

/**
 * Instantiates an unmodified LX Music custom source script inside an isolated
 * closure and exposes it through the uniform Router `Provider` contract.
 */
export async function mountVendorProvider(
  vendor: VendorDefinition,
  realLx: LxHost,
  initTimeoutMs = 3000,
): Promise<Provider | null> {
  let requestHandler: ((payload: LxRequestEvent) => Promise<unknown> | unknown) | null = null;
  let declaredSources: Partial<Record<Platform, Quality[]>> = {};
  let resolveInit!: (ok: boolean) => void;
  const initPromise = new Promise<boolean>((r) => {
    resolveInit = r;
  });

  const virtualLx: LxHost = {
    EVENT_NAMES: realLx.EVENT_NAMES,
    env: realLx.env || 'desktop',
    version: realLx.version || '2.0.0',
    currentScriptInfo: { ...vendor.meta },
    on(event, handler) {
      if (event === realLx.EVENT_NAMES.request || event === 'request') {
        requestHandler = handler;
      }
    },
    send(event, data) {
      if (event === realLx.EVENT_NAMES.inited || event === 'inited') {
        const rawSources = (data as { sources?: Record<string, unknown> } | undefined)?.sources || {};
        const parsed: Partial<Record<Platform, Quality[]>> = {};
        for (const pf of ['kw', 'kg', 'tx', 'wy', 'mg'] as const) {
          if (rawSources[pf] !== undefined) {
            const quals = normalizeQualities(rawSources[pf]);
            if (quals.length > 0) parsed[pf] = quals;
          }
        }
        declaredSources = parsed;
        resolveInit(true);
      }
      // Intentionally ignore vendor updateAlert so child scripts cannot hijack router notifications.
    },
    request(url, options, callback) {
      const safeOpts = typeof options === 'function' ? {} : options || {};
      const cb = typeof options === 'function' ? options : callback;
      return realLx.request(url, safeOpts, (err, resp, body) => {
        const safeResp = resp ?? { statusCode: 0, headers: {}, body: '' };
        try {
          cb(err, safeResp, body ?? safeResp.body);
        } catch {
          // Isolate vendor callback crashes (e.g., reading resp.body when err != null)
        }
      });
    },
    utils: realLx.utils,
  };

  const silentConsole = createSilentConsole();
  const sandbox = createIsolatedGlobal(virtualLx, silentConsole);

  const timer = setTimeout(() => resolveInit(false), initTimeoutMs);
  try {
    vendor.run(virtualLx, sandbox, sandbox, sandbox, silentConsole);
  } catch {
    clearTimeout(timer);
    return null;
  }

  const ok = await initPromise;
  clearTimeout(timer);
  const handler = requestHandler as ((payload: LxRequestEvent) => Promise<unknown> | unknown) | null;
  if (!ok || !handler) return null;
  const sourcesMap = declaredSources;

  return {
    id: vendor.id,
    name: vendor.meta.name || vendor.id,
    version: vendor.meta.version || '1.0.0',
    supports(platform, quality) {
      const list = sourcesMap[platform];
      return Boolean(list && list.includes(quality));
    },
    getSupportedQualities(platform) {
      return sourcesMap[platform] ? [...sourcesMap[platform]!] : [];
    },
    async resolveMusicUrl(platform, musicInfo: MusicInfo, quality) {
      const normalizedInfo: MusicInfo = {
        ...musicInfo,
        songmid: musicInfo.songmid ?? musicInfo.songId ?? musicInfo.id,
      };
      const result = await handler({
        source: platform,
        action: 'musicUrl',
        info: {
          type: quality,
          musicInfo: normalizedInfo,
        },
      });
      if (typeof result !== 'string' || !result) {
        throw new Error('empty_url');
      }
      return result;
    },
  };
}
