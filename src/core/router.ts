import { CircuitBreaker, isHardFailureReason } from './circuit-breaker.js';
import {
  QUALITY_ORDER,
  type MusicInfo,
  type Platform,
  type Provider,
  type Quality,
  type ResolveAttempt,
  type ResolveResult,
  type RouteTable,
  type RouterOptions,
} from './types.js';
import { verifyPlayableUrl } from './verifier.js';
import type { LxRequestFn } from './types.js';

export function buildQualityDowngradeChain(requested: Quality): Quality[] {
  const idx = QUALITY_ORDER.indexOf(requested);
  if (idx === -1) return ['128k'];
  return QUALITY_ORDER.slice(idx);
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Orchestrates musicUrl resolution across ordered providers using:
 * - `first` priority ordering per platform
 * - per-(Provider, Platform) circuit breaker with passive half-open recovery
 * - quality-first horizontal fallback before quality downgrade
 * - anti-trial stream verification
 */
export class SourceRouter {
  private readonly providers = new Map<string, Provider>();
  private routeTable: RouteTable;
  private readonly breaker: CircuitBreaker;
  private readonly lxRequest: LxRequestFn;
  private readonly attemptTimeoutMs: number;
  private readonly totalBudgetMs: number;
  private readonly verifyTimeoutMs: number;
  private readonly minAudioBytes: number;
  private readonly enableStreamVerify: boolean;
  private readonly now: () => number;
  private readonly onLog?: (message: string) => void;

  constructor(
    providers: readonly Provider[],
    routeTable: RouteTable,
    lxRequest: LxRequestFn,
    options: RouterOptions = {},
    breaker = new CircuitBreaker(),
  ) {
    for (const p of providers) {
      this.providers.set(p.id, p);
    }
    this.routeTable = routeTable;
    this.lxRequest = lxRequest;
    this.breaker = breaker;
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? 4000;
    this.totalBudgetMs = options.totalBudgetMs ?? 12000;
    this.verifyTimeoutMs = options.verifyTimeoutMs ?? 1500;
    this.minAudioBytes = options.minAudioBytes ?? 500_000;
    this.enableStreamVerify = options.enableStreamVerify ?? true;
    this.now = options.now ?? (() => Date.now());
    this.onLog = options.onLog;
  }

  updateRouteTable(nextRoutes: RouteTable): void {
    this.routeTable = nextRoutes;
  }

  getRouteTable(): RouteTable {
    return this.routeTable;
  }

  getCircuitBreaker(): CircuitBreaker {
    return this.breaker;
  }

  getAggregatedSources(): Partial<Record<Platform, { type: 'music'; actions: ['musicUrl']; qualitys: Quality[] }>> {
    const result: Partial<Record<Platform, { type: 'music'; actions: ['musicUrl']; qualitys: Quality[] }>> = {};
    const platforms = Object.keys(this.routeTable) as Platform[];

    for (const pf of platforms) {
      const qualitySet = new Set<Quality>();
      for (const providerId of this.routeTable[pf] || []) {
        const provider = this.providers.get(providerId);
        if (!provider) continue;
        for (const q of provider.getSupportedQualities(pf)) {
          qualitySet.add(q);
        }
      }
      if (qualitySet.size > 0) {
        const ordered = QUALITY_ORDER.filter((q) => qualitySet.has(q)).reverse();
        result[pf] = {
          type: 'music',
          actions: ['musicUrl'],
          qualitys: ordered,
        };
      }
    }

    return result;
  }

  async resolve(
    platform: Platform,
    musicInfo: MusicInfo,
    requestedQuality: Quality,
  ): Promise<ResolveResult> {
    const startedAt = this.now();
    const qualityChain = buildQualityDowngradeChain(requestedQuality);
    const orderedIds = this.routeTable[platform] || [];
    const attempts: ResolveAttempt[] = [];

    for (const quality of qualityChain) {
      for (const providerId of orderedIds) {
        const elapsed = this.now() - startedAt;
        if (elapsed >= this.totalBudgetMs) {
          const errMsg = this.formatError(platform, attempts, 'total_budget_exceeded');
          this.emitLog(platform, musicInfo, requestedQuality, null, attempts, startedAt);
          throw new Error(errMsg);
        }

        const provider = this.providers.get(providerId);
        if (!provider || !provider.supports(platform, quality)) {
          continue;
        }

        const currentNow = this.now();
        const state = this.breaker.canAttempt(providerId, platform, currentNow);
        if (state === 'open') {
          continue;
        }
        if (state === 'half-open' && !this.breaker.markProbeStarted(providerId, platform, currentNow)) {
          continue;
        }

        const attemptStart = this.now();
        const remainingBudget = Math.max(200, this.totalBudgetMs - (attemptStart - startedAt));
        const timeoutMs = Math.min(this.attemptTimeoutMs, remainingBudget);

        try {
          const url = await withTimeout(
            provider.resolveMusicUrl(platform, musicInfo, quality),
            timeoutMs,
            'attempt_timeout',
          );
          const verify = await verifyPlayableUrl(url, this.lxRequest, {
            timeoutMs: Math.min(this.verifyTimeoutMs, Math.max(200, this.totalBudgetMs - (this.now() - startedAt))),
            minAudioBytes: this.minAudioBytes,
            enableStreamVerify: this.enableStreamVerify,
          });

          const ms = this.now() - attemptStart;
          if (verify.valid) {
            this.breaker.recordSuccess(providerId, platform);
            attempts.push({ providerId, quality, ok: true, ms, reason: verify.reason });
            this.emitLog(platform, musicInfo, requestedQuality, { providerId, quality }, attempts, startedAt);
            return { url: url.trim(), providerId, quality, attempts };
          }

          this.breaker.recordFailure(providerId, platform, verify.reason, {
            isHardError: isHardFailureReason(verify.reason),
            now: this.now(),
          });
          attempts.push({ providerId, quality, ok: false, ms, reason: verify.reason });
        } catch (err) {
          const ms = this.now() - attemptStart;
          const reason = err instanceof Error ? err.message : String(err);
          this.breaker.recordFailure(providerId, platform, reason, {
            isHardError: isHardFailureReason(reason),
            now: this.now(),
          });
          attempts.push({ providerId, quality, ok: false, ms, reason });
        }
      }
    }

    this.emitLog(platform, musicInfo, requestedQuality, null, attempts, startedAt);
    throw new Error(this.formatError(platform, attempts, 'all_providers_failed'));
  }

  private emitLog(
    platform: Platform,
    musicInfo: MusicInfo,
    requestedQuality: Quality,
    winner: { providerId: string; quality: Quality } | null,
    attempts: readonly ResolveAttempt[],
    startedAt: number,
  ): void {
    if (!this.onLog) return;
    const title = musicInfo.name || String(musicInfo.songmid ?? musicInfo.songId ?? '');
    const totalMs = this.now() - startedAt;
    const failed = attempts.filter((a) => !a.ok).map((a) => `${a.providerId}@${a.quality}:${a.reason}`);
    const outcome = winner ? `OK via ${winner.providerId}@${winner.quality}` : 'FAIL';
    const tail = failed.length > 0 ? ` | failed: ${failed.join(', ')}` : '';
    this.onLog(`[lx-router] ${platform} "${title}" (${requestedQuality}) -> ${outcome} (${totalMs}ms)${tail}`);
  }

  private formatError(platform: Platform, attempts: readonly ResolveAttempt[], prefix: string): string {
    if (attempts.length === 0) {
      return `${prefix}(${platform}): no eligible providers`;
    }
    const summary = attempts
      .slice(-4)
      .map((a) => `${a.providerId}@${a.quality}:${a.reason}`)
      .join('; ');
    return `${prefix}(${platform}): ${summary}`;
  }
}
