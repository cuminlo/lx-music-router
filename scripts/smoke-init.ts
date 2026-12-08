import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { PLATFORMS } from '../src/core/types.js';
import { loadBundleInStrictSandbox } from './lx-sandbox.js';

const MAX_BUNDLE_BYTES = 800 * 1024;

async function main(): Promise<void> {
  const bundlePath = path.join(process.cwd(), 'dist/lx-music-router.js');
  const stat = fs.statSync(bundlePath);

  assert.ok(
    stat.size < MAX_BUNDLE_BYTES,
    `Bundle size ${stat.size} bytes exceeds limit ${MAX_BUNDLE_BYTES}`,
  );

  const loaded = loadBundleInStrictSandbox(bundlePath);

  // Verify the compiled router engine (tail of bundle) introduces zero eval/new Function
  const engineTail = loaded.bundle.slice(-20_000);
  assert.ok(
    !/\beval\s*\(|new\s+Function\s*\(/.test(engineTail),
    'Engine bundle tail must not contain eval or new Function',
  );

  assert.strictEqual(loaded.preInitError, null, `Pre-init unhandledRejection caught: ${String(loaded.preInitError)}`);
  assert.ok(loaded.initedSources !== null, 'lx.send(inited) must fire synchronously on script load');
  assert.ok(loaded.requestHandler !== null, 'lx.on(request) must be registered synchronously');

  for (const pf of PLATFORMS) {
    assert.ok(loaded.initedSources[pf], `Platform ${pf} missing from inited sources`);
  }

  // Allow any background vendor init microtasks/timers briefly so unhandledRejection check catches leaks
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(loaded.preInitError, null, `Delayed pre-init error: ${String(loaded.preInitError)}`);

  console.log(
    `[smoke-init] OK: ${(stat.size / 1024).toFixed(1)} KB | sync inited in ${loaded.initedElapsedMs}ms | platforms=${Object.keys(loaded.initedSources).join(',')}`,
  );
  process.exit(0);
}

void main();
