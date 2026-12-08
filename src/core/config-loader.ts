import type { LxHost, LxScriptInfo, RouteManifest, RouteTable } from './types.js';
import { PLATFORMS } from './types.js';

export const DEFAULT_MANIFEST_URLS: readonly string[] = [
  'https://cdn.jsdelivr.net/gh/CuminLo/lx-music-router@main/dist/providers.json',
  'https://raw.githubusercontent.com/CuminLo/lx-music-router/main/dist/providers.json',
];

function isValidRouteTable(candidate: unknown): candidate is RouteTable {
  if (!candidate || typeof candidate !== 'object') return false;
  const obj = candidate as Record<string, unknown>;
  return PLATFORMS.some((pf) => Array.isArray(obj[pf]));
}

export function extractHeaderTag(rawScript: string, tag: string): string {
  if (!rawScript) return '';
  const match = rawScript.match(new RegExp(`@${tag}\\s+([^\\r\\n]*)`));
  return match ? match[1].trim() : '';
}

function fetchJsonViaLx(lx: LxHost, url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('manifest_timeout'));
      }
    }, timeoutMs);

    try {
      lx.request(url, { method: 'GET', timeout: timeoutMs }, (err, resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err || !resp || resp.statusCode < 200 || resp.statusCode >= 300) {
          return reject(err || new Error(`http_${resp?.statusCode ?? 0}`));
        }
        try {
          const data = typeof resp.body === 'string' ? JSON.parse(resp.body) : resp.body;
          resolve(data);
        } catch (parseErr) {
          reject(parseErr);
        }
      });
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });
}

/**
 * Fetches an updated remote `providers.json` manifest asynchronously without
 * blocking script initialization. Supports optional `@config_url` header override.
 */
export async function refreshRemoteRoutes(
  lx: LxHost,
  scriptInfo: LxScriptInfo | undefined,
  onRoutesLoaded: (routes: RouteTable) => void,
  timeoutMs = 3000,
): Promise<boolean> {
  const customUrl = scriptInfo?.rawScript ? extractHeaderTag(scriptInfo.rawScript, 'config_url') : '';
  const urls = customUrl && /^https?:\/\//i.test(customUrl)
    ? [customUrl, ...DEFAULT_MANIFEST_URLS]
    : [...DEFAULT_MANIFEST_URLS];

  for (const url of urls) {
    try {
      const payload = (await fetchJsonViaLx(lx, url, timeoutMs)) as Partial<RouteManifest> | null;
      if (payload && isValidRouteTable(payload.routes)) {
        onRoutesLoaded(payload.routes);
        return true;
      }
    } catch {
      // Try next mirror silently
    }
  }
  return false;
}
