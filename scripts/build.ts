import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { build as esbuild } from 'esbuild';
import { PLATFORMS, type Platform, type RouteManifest, type RouteTable } from '../src/core/types.js';

interface RegistryEntry {
  id: string;
  name: string;
  file: string;
  sourceUrl: string;
  origin: string;
  enabled: boolean;
  pin?: Partial<Record<Platform, number>>;
  disablePlatforms?: Platform[];
}

interface Registry {
  providers: RegistryEntry[];
}

function parseScriptHeader(raw: string, fallbackName: string) {
  const getTag = (tag: string) => {
    const m = raw.match(new RegExp(`@${tag}\\s+([^\\r\\n]*)`));
    return m ? m[1].trim() : '';
  };
  return {
    name: getTag('name') || fallbackName,
    description: getTag('description'),
    version: getTag('version') || '1.0.0',
    author: getTag('author'),
    homepage: getTag('homepage'),
    rawScript: raw,
  };
}

function loadOrCreateDefaultRoutes(root: string, enabledIds: string[]): RouteTable {
  const manifestPath = path.join(root, 'dist/providers.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<RouteManifest>;
      if (manifest.routes) {
        const validSet = new Set(enabledIds);
        const cleaned: RouteTable = { kw: [], kg: [], tx: [], wy: [], mg: [] };
        for (const pf of PLATFORMS) {
          const existing = (manifest.routes[pf] || []).filter((id) => validSet.has(id));
          const missing = enabledIds.filter((id) => !existing.includes(id));
          cleaned[pf] = [...existing, ...missing];
        }
        return cleaned;
      }
    } catch {
      // fall through to default
    }
  }
  return {
    kw: [...enabledIds],
    kg: [...enabledIds],
    tx: [...enabledIds],
    wy: [...enabledIds],
    mg: [...enabledIds],
  };
}

async function main(): Promise<void> {
  const root = process.cwd();
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  const registry = JSON.parse(fs.readFileSync(path.join(root, 'sources/registry.json'), 'utf8')) as Registry;

  const enabled = registry.providers.filter((p) => p.enabled);
  const vendorBlocks: string[] = [];
  const enabledIds: string[] = [];

  for (const item of enabled) {
    const vendorPath = path.join(root, item.file);
    if (!fs.existsSync(vendorPath)) {
      console.warn(`[build] missing vendor file: ${item.file}, skipped`);
      continue;
    }
    let raw = fs.readFileSync(vendorPath, 'utf8');
    raw = raw.replace(/\/\/#\s*sourceMappingURL=.*$/gm, '');
    const meta = parseScriptHeader(raw, item.name);
    enabledIds.push(item.id);

    vendorBlocks.push(`  {
    id: ${JSON.stringify(item.id)},
    meta: ${JSON.stringify(meta)},
    run: function(lx, globalThis, window, self, console) {
;
${raw}
;
    }
  }`);
  }

  const embeddedRoutes = loadOrCreateDefaultRoutes(root, enabledIds);

  const engineResult = await esbuild({
    entryPoints: [path.join(root, 'src/index.ts')],
    bundle: true,
    write: false,
    platform: 'neutral',
    target: 'es2020',
    format: 'iife',
    minify: true,
    legalComments: 'none',
  });

  const engineCode = engineResult.outputFiles[0]?.text || '';
  const distDir = path.join(root, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  const headerBanner = `/*!
 * @name LX Music Router (多源聚合路由)
 * @description 能播优先、其次音质：动态分批并发 + 500ms 音质宽限窗 + 时间衰减 EWMA + 分平台熔断隔离
 * @version v${pkg.version}
 * @author CuminLo
 * @homepage https://github.com/CuminLo/lx-music-router
 */`;

  const finalBundle = `${headerBanner}
;(function() {
var __LX_EMBEDDED_ROUTES__ = ${JSON.stringify(embeddedRoutes)};
var __LX_BUNDLED_VENDORS__ = [
${vendorBlocks.join(',\n')}
];
${engineCode}
})();
`;

  // Verify the entire single-file bundle parses cleanly as a standalone JS script
  new vm.Script(finalBundle, { filename: 'lx-music-router.js' });

  const outFile = path.join(distDir, 'lx-music-router.js');
  fs.writeFileSync(outFile, finalBundle, 'utf8');

  const manifestPath = path.join(distDir, 'providers.json');
  if (!fs.existsSync(manifestPath)) {
    const initialManifest: RouteManifest = {
      version: 1,
      updatedAt: new Date().toISOString(),
      routes: embeddedRoutes,
    };
    fs.writeFileSync(manifestPath, JSON.stringify(initialManifest, null, 2), 'utf8');
  }

  const stat = fs.statSync(outFile);
  console.log(`[build] built ${outFile} (${(stat.size / 1024).toFixed(1)} KB) with ${enabledIds.length} providers`);
}

void main();
