import { AdaptiveStats } from './adaptive-stats.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { classifyFailure } from './failure-classifier.js';
import { TtlCache } from './ttl-cache.js';
import {
  QUALITY_ORDER,
  type LxRequestFn,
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

function isBetterQuality(candidate: Quality, current: Quality): boolean {
  const idxA = QUALITY_ORDER.indexOf(candidate);
  const idxB = QUALITY_ORDER.indexOf(current);
  if (idxA === -1) return false;
  if (idxB === -1) return true;
  return idxA < idxB;
}

function meetsRequestedQuality(delivered: Quality, requested: Quality): boolean {
  const idxA = QUALITY_ORDER.indexOf(delivered);
  const idxB = QUALITY_ORDER.indexOf(requested);
  if (idxA === -1 || idxB === -1) return delivered === requested;
  return idxA <= idxB;
}

type AttemptSuccess = {
  ok: true;
  url: string;
  providerId: string;
  quality: Quality;
  ms: number;
  reason: string;
};

type AttemptFailure = {
  ok: false;
  providerId: string;
  quality: Quality;
  ms: number;
  reason: string;
  cancelled?: boolean;
};

type AttemptOutcome = AttemptSuccess | AttemptFailure;

/**
 * Playability-first musicUrl router using:
 * - dynamic time-decayed EWMA provider ranking (65% playability / 20% speed / 15% quality)
 * - tiered concurrent batch racing (default batchSize=2, maxBatches=3)
 * - 500ms quality grace window when fallback quality arrives before lossless
 * - TrackMiss vs ProviderFault circuit isolation + all-open failsafe
 * - rapid-skip generation cancellation + 5-minute in-memory TTL cache
 */
export class SourceRouter {
  private readonly providers = new Map<string, Provider>();
  private routeTable: RouteTable;
  private pinnedByPlatform = new Map<Platform, Set<string>>();
  private readonly breaker: CircuitBreaker;
  private readonly adaptive: AdaptiveStats;
  private readonly cache: TtlCache<{ url: string; providerId: string; quality: Quality }>;
  private readonly lxRequest: LxRequestFn;
  private readonly attemptTimeoutMs: number;
  private readonly batchTimeoutMs: number;
  private readonly totalBudgetMs: number;
  private readonly verifyTimeoutMs: number;
  private readonly minAudioBytes: number;
  private readonly enableStreamVerify: boolean;
  private readonly batchSize: number;
  private readonly maxBatches: number;
  private readonly graceWindowMs: number;
  private readonly now: () => number;
  private readonly onLog?: (message: string) => void;
  private generation = 0;

  constructor(
    providers: readonly Provider[],
    routeTable: RouteTable,
    lxRequest: LxRequestFn,
    options: RouterOptions = {},
    breaker = new CircuitBreaker(),
    adaptive?: AdaptiveStats,
  ) {
    for (const p of providers) {
      this.providers.set(p.id, p);
    }
    this.routeTable = routeTable;
    this.breaker = breaker;
    this.adaptive = adaptive ?? new AdaptiveStats({ halfLifeMs: options.ewmaHalfLifeMs ?? 600_000 });
    this.cache = new TtlCache(options.cacheTtlMs ?? 300_000, 200);
    this.lxRequest = lxRequest;
    this.batchTimeoutMs = options.batchTimeoutMs ?? 2500;
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? this.batchTimeoutMs;
    this.totalBudgetMs = options.totalBudgetMs ?? 8000;
    this.verifyTimeoutMs = options.verifyTimeoutMs ?? 1500;
    this.minAudioBytes = options.minAudioBytes ?? 500_000;
    this.enableStreamVerify = options.enableStreamVerify ?? true;
    this.batchSize = Math.max(1, options.batchSize ?? 2);
    this.maxBatches = Math.max(1, options.maxBatches ?? 5);
    this.graceWindowMs = Math.max(0, options.graceWindowMs ?? 500);
    this.now = options.now ?? (() => Date.now());
    this.onLog = options.onLog;
    if (options.pinnedByPlatform) {
      this.updatePinnedByPlatform(options.pinnedByPlatform);
    }
  }

  updateRouteTable(nextRoutes: RouteTable, pinnedByPlatform?: Partial<Record<Platform, string[]>>): void {
    this.routeTable = nextRoutes;
    if (pinnedByPlatform) {
      this.updatePinnedByPlatform(pinnedByPlatform);
    }
  }

  private updatePinnedByPlatform(map: Partial<Record<Platform, string[]>>): void {
    this.pinnedByPlatform.clear();
    for (const [pf, ids] of Object.entries(map) as [Platform, string[] | undefined][]) {
      if (ids && ids.length > 0) {
        this.pinnedByPlatform.set(pf, new Set(ids));
      }
    }
  }

  getRouteTable(): RouteTable {
    return this.routeTable;
  }

  getCircuitBreaker(): CircuitBreaker {
    return this.breaker;
  }

  getAdaptiveStats(): AdaptiveStats {
    return this.adaptive;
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

  private makeCacheKey(platform: Platform, musicInfo: MusicInfo, quality: Quality): string | null {
    const songKey = String(musicInfo.songmid ?? musicInfo.songId ?? musicInfo.hash ?? musicInfo.id ?? '').trim();
    if (!songKey) return null;
    return `${platform}:${songKey}:${quality}`;
  }

  private getEligibleQualities(provider: Provider, platform: Platform, requested: Quality): Quality[] {
    const chain = buildQualityDowngradeChain(requested);
    return chain.filter((q) => provider.supports(platform, q));
  }

  async resolve(
    platform: Platform,
    musicInfo: MusicInfo,
    requestedQuality: Quality,
  ): Promise<ResolveResult> {
    const gen = ++this.generation;
    const startedAt = this.now();

    const cacheKey = this.makeCacheKey(platform, musicInfo, requestedQuality);
    if (cacheKey) {
      const cached = this.cache.get(cacheKey, startedAt);
      if (cached) {
        const hitAttempt: ResolveAttempt = {
          providerId: cached.providerId,
          quality: cached.quality,
          ok: true,
          ms: 0,
          reason: 'cache_hit',
        };
        this.emitLog(platform, musicInfo, requestedQuality, cached, [hitAttempt], startedAt);
        return { ...cached, attempts: [hitAttempt] };
      }
    }

    const baseOrder = this.routeTable[platform] || [];
    const pinnedSet = this.pinnedByPlatform.get(platform) ?? new Set<string>();
    const rankedIds = this.adaptive.rankProviders(platform, baseOrder, pinnedSet, startedAt);
    const attempts: ResolveAttempt[] = [];

    const supportedIds = rankedIds.filter((id) => {
      const p = this.providers.get(id);
      return Boolean(p && this.getEligibleQualities(p, platform, requestedQuality).length > 0);
    });

    const healthyIds = supportedIds.filter(
      (id) => this.breaker.canAttempt(id, platform, this.now()) !== 'open',
    );

    let orderedCandidates: string[];
    let forceEmergency = false;
    if (healthyIds.length > 0) {
      orderedCandidates = healthyIds;
    } else if (supportedIds.length > 0) {
      const nowTs = this.now();
      const idxMap = new Map<string, number>();
      supportedIds.forEach((id, i) => idxMap.set(id, i));
      orderedCandidates = [...supportedIds]
        .sort((a, b) => {
          const ca = this.breaker.getSnapshot(a, platform, nowTs).cooldownUntil ?? 0;
          const cb = this.breaker.getSnapshot(b, platform, nowTs).cooldownUntil ?? 0;
          if (ca !== cb) return ca - cb;
          return (idxMap.get(a) ?? 0) - (idxMap.get(b) ?? 0);
        })
        .slice(0, this.batchSize);
      forceEmergency = true;
    } else {
      this.emitLog(platform, musicInfo, requestedQuality, null, attempts, startedAt);
      throw new Error(this.formatError(platform, attempts, 'all_providers_failed'));
    }

    const batches: string[][] = [];
    for (let i = 0; i < orderedCandidates.length && batches.length < this.maxBatches; i += this.batchSize) {
      batches.push(orderedCandidates.slice(i, i + this.batchSize));
    }

    for (const batchIds of batches) {
      if (gen !== this.generation) {
        throw new Error('superseded_by_newer_request');
      }
      const elapsed = this.now() - startedAt;
      if (elapsed >= this.totalBudgetMs) {
        const errMsg = this.formatError(platform, attempts, 'total_budget_exceeded');
        this.emitLog(platform, musicInfo, requestedQuality, null, attempts, startedAt);
        throw new Error(errMsg);
      }

      const batchDeadlineMs = Math.min(this.now() + this.batchTimeoutMs, startedAt + this.totalBudgetMs);
      const winner = await this.runBatch(
        platform,
        musicInfo,
        requestedQuality,
        batchIds,
        batchDeadlineMs,
        gen,
        attempts,
        forceEmergency,
      );

      if (gen !== this.generation) {
        throw new Error('superseded_by_newer_request');
      }

      if (winner) {
        if (cacheKey) {
          this.cache.set(
            cacheKey,
            { url: winner.url, providerId: winner.providerId, quality: winner.quality },
            this.now(),
          );
        }
        this.emitLog(platform, musicInfo, requestedQuality, winner, attempts, startedAt);
        return {
          url: winner.url,
          providerId: winner.providerId,
          quality: winner.quality,
          attempts,
        };
      }
    }

    this.emitLog(platform, musicInfo, requestedQuality, null, attempts, startedAt);
    throw new Error(this.formatError(platform, attempts, 'all_providers_failed'));
  }

  private runBatch(
    platform: Platform,
    musicInfo: MusicInfo,
    requestedQuality: Quality,
    batchIds: readonly string[],
    batchDeadlineMs: number,
    gen: number,
    attempts: ResolveAttempt[],
    forceEmergency: boolean,
  ): Promise<AttemptSuccess | null> {
    if (batchIds.length === 0) return Promise.resolve(null);

    return new Promise((resolve) => {
      let settled = false;
      let pendingCount = batchIds.length;
      let best: AttemptSuccess | null = null;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      let batchTimer: ReturnType<typeof setTimeout> | null = null;

      const finish = (winner: AttemptSuccess | null) => {
        if (settled) return;
        settled = true;
        if (graceTimer) clearTimeout(graceTimer);
        if (batchTimer) clearTimeout(batchTimer);
        resolve(winner);
      };

      const batchWindowMs = Math.max(100, batchDeadlineMs - this.now());
      batchTimer = setTimeout(() => finish(best), batchWindowMs);

      const useComplementaryFallback =
        batchIds.length >= 2 && isBetterQuality(requestedQuality, '320k');

      batchIds.forEach((providerId, slotIdx) => {
        const slotTargetQuality: Quality =
          useComplementaryFallback && slotIdx >= 1 ? '320k' : requestedQuality;

        void this.resolveProviderBestEffort(
          providerId,
          platform,
          musicInfo,
          slotTargetQuality,
          requestedQuality,
          batchDeadlineMs,
          gen,
          attempts,
          forceEmergency,
        )
          .then((res) => {
            pendingCount -= 1;
            if (settled) return;
            if (gen !== this.generation) {
              finish(null);
              return;
            }

            if (res.ok) {
              if (!best || isBetterQuality(res.quality, best.quality)) {
                best = res;
              }
              if (meetsRequestedQuality(best.quality, requestedQuality) || pendingCount === 0) {
                finish(best);
                return;
              }
              if (!graceTimer) {
                const rem = Math.max(0, batchDeadlineMs - this.now());
                if (this.graceWindowMs <= 0 || rem <= 0) {
                  finish(best);
                  return;
                }
                graceTimer = setTimeout(() => finish(best), Math.min(this.graceWindowMs, rem));
              }
              return;
            }

            if (pendingCount === 0) {
              finish(best);
            }
          })
          .catch(() => {
            pendingCount -= 1;
            if (!settled && pendingCount === 0) {
              finish(best);
            }
          });
      });
    });
  }

  private async resolveProviderBestEffort(
    providerId: string,
    platform: Platform,
    musicInfo: MusicInfo,
    targetQuality: Quality,
    maxAllowedQuality: Quality,
    batchDeadlineMs: number,
    gen: number,
    attempts: ResolveAttempt[],
    forceEmergency: boolean,
  ): Promise<AttemptOutcome> {
    const provider = this.providers.get(providerId);
    if (!provider) {
      return { ok: false, providerId, quality: targetQuality, ms: 0, reason: 'missing_provider' };
    }

    let eligibleQuals = this.getEligibleQualities(provider, platform, targetQuality);
    if (eligibleQuals.length === 0) {
      // If fallback target (e.g. 320k/128k) isn't supported by this provider, fall back to its highest under maxAllowedQuality
      eligibleQuals = this.getEligibleQualities(provider, platform, maxAllowedQuality);
    }
    if (eligibleQuals.length === 0) {
      return { ok: false, providerId, quality: targetQuality, ms: 0, reason: 'unsupported_quality' };
    }

    const primaryQ = eligibleQuals[0];
    const first = await this.attemptOne(
      providerId,
      platform,
      musicInfo,
      primaryQ,
      batchDeadlineMs,
      gen,
      attempts,
      forceEmergency,
    );

    if (first.ok || first.cancelled) {
      return first;
    }

    // If lossless/320k missed for this specific track, immediately fall back to 128k inside the same batch
    if (
      classifyFailure(first.reason) === 'track_miss' &&
      primaryQ !== '128k' &&
      eligibleQuals.includes('128k') &&
      gen === this.generation &&
      batchDeadlineMs - this.now() > 300
    ) {
      return this.attemptOne(
        providerId,
        platform,
        musicInfo,
        '128k',
        batchDeadlineMs,
        gen,
        attempts,
        forceEmergency,
      );
    }

    return first;
  }

  private async attemptOne(
    providerId: string,
    platform: Platform,
    musicInfo: MusicInfo,
    quality: Quality,
    deadlineMs: number,
    gen: number,
    attempts: ResolveAttempt[],
    forceEmergency = false,
  ): Promise<AttemptOutcome> {
    if (gen !== this.generation) {
      return { ok: false, providerId, quality, ms: 0, reason: 'superseded', cancelled: true };
    }

    const provider = this.providers.get(providerId);
    if (!provider) {
      return { ok: false, providerId, quality, ms: 0, reason: 'missing_provider' };
    }

    const attemptNow = this.now();
    const state = this.breaker.canAttempt(providerId, platform, attemptNow);
    if (!forceEmergency) {
      if (state === 'open') {
        return { ok: false, providerId, quality, ms: 0, reason: 'circuit_open' };
      }
      if (state === 'half-open' && !this.breaker.markProbeStarted(providerId, platform, attemptNow)) {
        return { ok: false, providerId, quality, ms: 0, reason: 'circuit_open' };
      }
    }

    const attemptStart = this.now();
    const remainingBudget = Math.max(200, deadlineMs - attemptStart);
    const timeoutMs = Math.min(this.attemptTimeoutMs, remainingBudget);

    try {
      const url = await withTimeout(
        provider.resolveMusicUrl(platform, musicInfo, quality),
        timeoutMs,
        'attempt_timeout',
      );
      if (gen !== this.generation) {
        return {
          ok: false,
          providerId,
          quality,
          ms: this.now() - attemptStart,
          reason: 'superseded',
          cancelled: true,
        };
      }

      const verify = await verifyPlayableUrl(url, this.lxRequest, {
        timeoutMs: Math.min(this.verifyTimeoutMs, Math.max(200, deadlineMs - this.now())),
        minAudioBytes: this.minAudioBytes,
        interval: typeof musicInfo.interval === 'string' ? musicInfo.interval : undefined,
        enableStreamVerify: this.enableStreamVerify,
      });

      const ms = this.now() - attemptStart;
      if (verify.valid) {
        this.breaker.recordSuccess(providerId, platform);
        this.adaptive.record(providerId, platform, true, ms, quality, this.now());
        attempts.push({ providerId, quality, ok: true, ms, reason: verify.reason });
        return { ok: true, url: url.trim(), providerId, quality, ms, reason: verify.reason };
      }

      this.recordFailureByKind(providerId, platform, verify.reason, ms, quality);
      attempts.push({ providerId, quality, ok: false, ms, reason: verify.reason });
      return { ok: false, providerId, quality, ms, reason: verify.reason };
    } catch (err) {
      const ms = this.now() - attemptStart;
      const reason = err instanceof Error ? err.message : String(err);
      this.recordFailureByKind(providerId, platform, reason, ms, quality);
      attempts.push({ providerId, quality, ok: false, ms, reason });
      return { ok: false, providerId, quality, ms, reason };
    }
  }

  private recordFailureByKind(
    providerId: string,
    platform: Platform,
    reason: string,
    ms: number,
    quality: Quality,
  ): void {
    const kind = classifyFailure(reason);
    if (kind === 'provider_fault') {
      this.adaptive.record(providerId, platform, false, ms, quality, this.now());
      this.breaker.recordFailure(providerId, platform, reason, { now: this.now() });
    }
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
