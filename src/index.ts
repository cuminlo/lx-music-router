import { refreshRemoteRoutes } from './core/config-loader.js';
import { SourceRouter } from './core/router.js';
import type { LxHost, MusicInfo, Platform, Provider, Quality, RouteTable } from './core/types.js';
import { mountVendorProvider, type VendorDefinition } from './core/virtual-lx.js';

declare const __LX_BUNDLED_VENDORS__: readonly VendorDefinition[] | undefined;
declare const __LX_EMBEDDED_ROUTES__: RouteTable | undefined;

export const DECLARED_SOURCES: Record<
  Platform,
  { type: 'music'; actions: ['musicUrl']; qualitys: Quality[] }
> = {
  kw: {
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],
  },
  kg: {
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],
  },
  tx: {
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'atmos_plus', 'master'],
  },
  wy: {
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],
  },
  mg: {
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k', '320k', 'flac', 'flac24bit', 'hires', 'atmos', 'master'],
  },
};

async function initRouter(
  lx: LxHost,
  vendors: readonly VendorDefinition[],
  embeddedRoutes: RouteTable,
): Promise<SourceRouter> {
  const failedVendors: string[] = [];
  const mounted = await Promise.all(
    vendors.map(async (vendor) => {
      try {
        const provider = await mountVendorProvider(vendor, lx);
        if (!provider) {
          failedVendors.push(`${vendor.id}:init_failed`);
        }
        return provider;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        failedVendors.push(`${vendor.id}:${reason}`);
        return null;
      }
    }),
  );
  const providers: Provider[] = mounted.filter((p): p is Provider => p !== null);

  try {
    const failedTail = failedVendors.length > 0 ? ` | failed: ${failedVendors.join(', ')}` : '';
    console.log(
      `[lx-router] mounted ${providers.length}/${vendors.length} providers (env=${lx.env || 'unknown'})${failedTail}`,
    );
  } catch {
    // ignore if host console unavailable
  }

  const router = new SourceRouter(providers, embeddedRoutes, lx.request.bind(lx), {
    batchSize: 2,
    maxBatches: 5,
    batchTimeoutMs: 4000,
    attemptTimeoutMs: 4000,
    totalBudgetMs: 10000,
    graceWindowMs: 500,
    verifyTimeoutMs: 1500,
    minAudioBytes: 500_000,
    enableStreamVerify: true,
    ewmaHalfLifeMs: 600_000,
    cacheTtlMs: 300_000,
    onLog: (msg) => {
      try {
        console.log(msg);
      } catch {
        // ignore if host console unavailable
      }
    },
  });

  void refreshRemoteRoutes(lx, lx.currentScriptInfo, (nextRoutes, pinned) => {
    router.updateRouteTable(nextRoutes, pinned);
  }).catch(() => false);

  return router;
}

export function bootstrapRouter(
  lx: LxHost,
  vendors: readonly VendorDefinition[],
  embeddedRoutes: RouteTable,
): Promise<SourceRouter> {
  // Mount vendors in background so unhandled async errors in any single vendor
  // cannot trip LX Music's pre-init error listener before `inited` is sent.
  const routerPromise = initRouter(lx, vendors, embeddedRoutes);

  lx.on(lx.EVENT_NAMES.request, async ({ source, action, info }) => {
    if (action !== 'musicUrl') {
      throw new Error(`Unsupported action: ${action}`);
    }
    const router = await routerPromise;
    const platform = source as Platform;
    const quality = (info?.type || '128k') as Quality;
    const musicInfo = (info?.musicInfo || {}) as MusicInfo;
    const result = await router.resolve(platform, musicInfo, quality);
    return result.url;
  });

  lx.send(lx.EVENT_NAMES.inited, {
    sources: DECLARED_SOURCES,
  });

  return routerPromise;
}

const runtimeLx = (globalThis as { lx?: LxHost }).lx;
if (
  runtimeLx &&
  typeof __LX_BUNDLED_VENDORS__ !== 'undefined' &&
  typeof __LX_EMBEDDED_ROUTES__ !== 'undefined'
) {
  bootstrapRouter(runtimeLx, __LX_BUNDLED_VENDORS__, __LX_EMBEDDED_ROUTES__);
}
