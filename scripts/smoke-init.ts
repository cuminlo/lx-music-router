import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { PLATFORMS } from '../src/core/types.js';
import { loadBundleInStrictSandbox } from './lx-sandbox.js';

const MAX_BUNDLE_BYTES = 800 * 1024;

function assertInitedPlatforms(initedSources: Record<string, unknown> | null, label: string): void {
  assert.ok(initedSources !== null, `[${label}] lx.send(inited) must fire synchronously on script load`);
  for (const pf of PLATFORMS) {
    assert.ok(initedSources[pf], `[${label}] Platform ${pf} missing from inited sources`);
  }
}

async function waitForMountLog(logs: readonly string[], timeoutMs = 4000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = logs.find((line) => line.includes('[lx-router] mounted '));
    if (found) return found;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for [lx-router] mounted summary log. Logs: ${logs.join(' | ')}`);
}

async function main(): Promise<void> {
  const bundlePath = path.join(process.cwd(), 'dist/lx-music-router.js');
  const stat = fs.statSync(bundlePath);

  assert.ok(
    stat.size < MAX_BUNDLE_BYTES,
    `Bundle size ${stat.size} bytes exceeds limit ${MAX_BUNDLE_BYTES}`,
  );

  const loaded = loadBundleInStrictSandbox(bundlePath, { env: 'desktop' });

  // Verify the compiled router engine (tail of bundle) introduces zero eval/new Function
  const engineTail = loaded.bundle.slice(-20_000);
  assert.ok(
    !/\beval\s*\(|new\s+Function\s*\(/.test(engineTail),
    'Engine bundle tail must not contain eval or new Function',
  );

  assert.strictEqual(loaded.preInitError, null, `Pre-init unhandledRejection caught: ${String(loaded.preInitError)}`);
  assertInitedPlatforms(loaded.initedSources, 'desktop');
  assert.ok(loaded.requestHandler !== null, 'lx.on(request) must be registered synchronously');

  // Allow any background vendor init microtasks/timers briefly so unhandledRejection check catches leaks
  await new Promise((r) => setTimeout(r, 400));
  assert.strictEqual(loaded.preInitError, null, `Delayed pre-init error: ${String(loaded.preInitError)}`);

  console.log(
    `[smoke-init] desktop OK: ${(stat.size / 1024).toFixed(1)} KB | sync inited in ${loaded.initedElapsedMs}ms | platforms=${Object.keys(loaded.initedSources!).join(',')}`,
  );

  // Mobile QuickJS minimal global sandbox verification
  const mobileLogs: string[] = [];
  const mobileLoaded = loadBundleInStrictSandbox(bundlePath, {
    env: 'mobile',
    stubNetwork: true,
    onLog: (msg) => mobileLogs.push(msg),
  });

  assert.strictEqual(
    mobileLoaded.preInitError,
    null,
    `Mobile pre-init unhandledRejection caught: ${String(mobileLoaded.preInitError)}`,
  );
  assertInitedPlatforms(mobileLoaded.initedSources, 'mobile');
  assert.ok(mobileLoaded.requestHandler !== null, '[mobile] lx.on(request) must be registered synchronously');

  const mountLog = await waitForMountLog(mobileLogs);
  const match = mountLog.match(/mounted\s+(\d+)\/(\d+)\s+providers/);
  assert.ok(match, `Unexpected mount summary format: ${mountLog}`);
  const mountedCount = Number(match[1]);
  const totalCount = Number(match[2]);
  assert.ok(mountedCount > 0, `Mobile sandbox mounted 0/${totalCount} providers: ${mountLog}`);

  let requestErrMsg = '';
  try {
    await mobileLoaded.requestHandler!({
      source: 'kw',
      action: 'musicUrl',
      info: { type: '128k', musicInfo: { songmid: '123', name: 'smoke-test' } },
    });
  } catch (err) {
    requestErrMsg = err instanceof Error ? err.message : String(err);
  }
  assert.ok(
    !requestErrMsg.includes('no eligible providers'),
    `Mobile sandbox failed with no eligible providers: ${requestErrMsg}`,
  );

  console.log(
    `[smoke-init] mobile OK: mounted ${mountedCount}/${totalCount} providers | sync inited in ${mobileLoaded.initedElapsedMs}ms`,
  );

  loaded.dispose();
  mobileLoaded.dispose();
  process.exit(0);
}

void main();
