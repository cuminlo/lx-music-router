import { refreshRemoteRoutes } from './core/config-loader.js';
import { SourceRouter } from './core/router.js';
import type { LxHost, MusicInfo, Platform, Provider, Quality, RouteTable } from './core/types.js';
import { mountVendorProvider, type VendorDefinition } from './core/virtual-lx.js';

declare const __LX_BUNDLED_VENDORS__: readonly VendorDefinition[] | undefined;
declare const __LX_EMBEDDED_ROUTES__: RouteTable | undefined;

export async function bootstrapRouter(
  lx: LxHost,
  vendors: readonly VendorDefinition[],
  embeddedRoutes: RouteTable,
): Promise<SourceRouter> {
  const mounted = await Promise.all(
    vendors.map((vendor) => mountVendorProvider(vendor, lx)),
  );
  const providers: Provider[] = mounted.filter((p): p is Provider => p !== null);

  const router = new SourceRouter(providers, embeddedRoutes, lx.request.bind(lx), {
    attemptTimeoutMs: 4000,
    totalBudgetMs: 12000,
    verifyTimeoutMs: 1500,
    minAudioBytes: 500_000,
    enableStreamVerify: true,
    onLog: (msg) => {
      try {
        console.log(msg);
      } catch {
        // ignore if host console unavailable
      }
    },
  });

  lx.on(lx.EVENT_NAMES.request, async ({ source, action, info }) => {
    if (action !== 'musicUrl') {
      throw new Error(`Unsupported action: ${action}`);
    }
    const platform = source as Platform;
    const quality = (info?.type || '128k') as Quality;
    const musicInfo = (info?.musicInfo || {}) as MusicInfo;
    const result = await router.resolve(platform, musicInfo, quality);
    return result.url;
  });

  lx.send(lx.EVENT_NAMES.inited, {
    sources: router.getAggregatedSources(),
  });

  void refreshRemoteRoutes(lx, lx.currentScriptInfo, (nextRoutes) => {
    router.updateRouteTable(nextRoutes);
  });

  return router;
}

const runtimeLx = (globalThis as { lx?: LxHost }).lx;
if (
  runtimeLx &&
  typeof __LX_BUNDLED_VENDORS__ !== 'undefined' &&
  typeof __LX_EMBEDDED_ROUTES__ !== 'undefined'
) {
  void bootstrapRouter(runtimeLx, __LX_BUNDLED_VENDORS__, __LX_EMBEDDED_ROUTES__);
}
