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

type AttemptOutcome =
  | { ok: true; url: string; providerId: string; quality: Quality; ms: number; reason: string }
  | { ok: false; providerId: string; quality: Quality; ms: number; reason: string; cancelled?: boolean };

function waitFirstOrTimeout<T>(
  promise: Promise<T>,
  delayMs: number,
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        resolve({ timedOut: true });
      }
    }, delayMs);

    promise.then(
      (value) => {
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve({ timedOut: false, value });
        }
      },
      () => {
        // Attempt promises always resolve to AttemptOutcome, but guard anyway
        if (!done) {
          done = true;
          clearTimeout(timer);
          resolve({ timedOut: true });
        }
      },
    );
  });
}

function raceFirstOk(
  p1: Promise<AttemptOutcome>,
  p2: Promise<AttemptOutcome>,
): Promise<{ winner: AttemptOutcome | null }> {
  return new Promise((resolve) => {
    let remaining = 2;
    let settled = false;

    const onResult = (res: AttemptOutcome) => {
      if (settled) return;
      if (res.ok) {
        settled = true;
        resolve({ winner: res });
        return;
      }
      remaining -= 1;
      if (remaining === 0) {
        settled = true;
        resolve({ winner: null });
      }
    };

    void p1.then(onResult);
    void p2.then(onResult);
  });
}

/**
 * Orchestrates musicUrl resolution across ordered providers using:
 * - adaptive window ranking + dynamic P90 hedged requests
 * - TrackMiss vs ProviderFault taxonomy (only faults trip per-platform circuits)
 * - high-quality tier pruning (top-K) + quality-first downgrade
 * - rapid-skip generation cancellation + bounded in-memory TTL cache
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
  private readonly totalBudgetMs: number;
  private readonly verifyTimeoutMs: number;
  private readonly minAudioBytes: number;
  private readonly enableStreamVerify: boolean;
  private readonly highQualityTopK: number;
  private readonly enableHedge: boolean;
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
    this.adaptive = adaptive ?? new AdaptiveStats({ defaultHedgeDelayMs: options.defaultHedgeDelayMs ?? 1500 });
    this.cache = new TtlCache(options.cacheTtlMs ?? 300_000, 200);
    this.lxRequest = lxRequest;
    this.attemptTimeoutMs = options.attemptTimeoutMs ?? 4000;
    this.totalBudgetMs = options.totalBudgetMs ?? 12000;
    this.verifyTimeoutMs = options.verifyTimeoutMs ?? 1500;
    this.minAudioBytes = options.minAudioBytes ?? 500_000;
    this.enableStreamVerify = options.enableStreamVerify ?? true;
    this.highQualityTopK = options.highQualityTopK ?? 3;
    this.enableHedge = options.enableHedge ?? true;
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

    const qualityChain = buildQualityDowngradeChain(requestedQuality);
    const baseOrder = this.routeTable[platform] || [];
    const pinnedSet = this.pinnedByPlatform.get(platform) ?? new Set<string>();
    const rankedIds = this.adaptive.rankProviders(platform, baseOrder, pinnedSet);
    const attempts: ResolveAttempt[] = [];

    for (const quality of qualityChain) {
      if (gen !== this.generation) {
        throw new Error('superseded_by_newer_request');
      }
      if (this.now() - startedAt >= this.totalBudgetMs) {
        const errMsg = this.formatError(platform, attempts, 'total_budget_exceeded');
        this.emitLog(platform, musicInfo, requestedQuality, null, attempts, startedAt);
        throw new Error(errMsg);
      }

      const supportedIds = rankedIds.filter((id) => {
        const p = this.providers.get(id);
        return Boolean(p && p.supports(platform, quality));
      });
      const healthyIds = supportedIds.filter(
        (id) => this.breaker.canAttempt(id, platform, this.now()) !== 'open',
      );

      let candidates: string[];
      let forceEmergency = false;
      if (healthyIds.length > 0) {
        candidates = quality === '128k' ? healthyIds : healthyIds.slice(0, this.highQualityTopK);
      } else if (supportedIds.length > 0) {
        // All-open failsafe: pick up to 2 providers with earliest cooldown expiration
        const nowTs = this.now();
        const idxMap = new Map<string, number>();
        supportedIds.forEach((id, i) => idxMap.set(id, i));
        candidates = [...supportedIds]
          .sort((a, b) => {
            const ca = this.breaker.getSnapshot(a, platform, nowTs).cooldownUntil ?? 0;
            const cb = this.breaker.getSnapshot(b, platform, nowTs).cooldownUntil ?? 0;
            if (ca !== cb) return ca - cb;
            return (idxMap.get(a) ?? 0) - (idxMap.get(b) ?? 0);
          })
          .slice(0, 2);
        forceEmergency = true;
      } else {
        candidates = [];
      }

      const winner = await this.tryQualityTier(
        platform,
        musicInfo,
        quality,
        candidates,
        startedAt,
        gen,
        attempts,
        forceEmergency,
      );

      if (gen !== this.generation) {
        throw new Error('superseded_by_newer_request');
      }

      if (winner) {
        if (cacheKey) {
          this.cache.set(cacheKey, { url: winner.url, providerId: winner.providerId, quality: winner.quality }, this.now());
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

  private async tryQualityTier(
    platform: Platform,
    musicInfo: MusicInfo,
    quality: Quality,
    candidates: readonly string[],
    startedAt: number,
    gen: number,
    attempts: ResolveAttempt[],
    forceEmergency = false,
  ): Promise<{ url: string; providerId: string; quality: Quality } | null> {
    if (candidates.length === 0) return null;

    let startIdx = 0;

    if (this.enableHedge && candidates.length >= 2) {
      const primaryId = candidates[0];
      const secondaryId = candidates[1];
      const hedgeDelayMs = this.adaptive.getHedgeDelayMs(primaryId, platform);

      const p1 = this.attemptOne(primaryId, platform, musicInfo, quality, startedAt, gen, attempts, forceEmergency);
      const race = await waitFirstOrTimeout(p1, hedgeDelayMs);

      if (gen !== this.generation) return null;

      if (!race.timedOut) {
        if (race.value.ok) {
          return { url: race.value.url, providerId: race.value.providerId, quality: race.value.quality };
        }
        // Primary already failed before hedgeDelayMs; continue sequentially from index 1
        startIdx = 1;
      } else {
        // Primary exceeded dynamic P90 hedge threshold -> launch secondary concurrently
        const p2 = this.attemptOne(secondaryId, platform, musicInfo, quality, startedAt, gen, attempts, forceEmergency);
        const { winner } = await raceFirstOk(p1, p2);
        if (gen !== this.generation) return null;
        if (winner && winner.ok) {
          return { url: winner.url, providerId: winner.providerId, quality: winner.quality };
        }
        startIdx = 2;
      }
    }

    for (let i = startIdx; i < candidates.length; i += 1) {
      if (gen !== this.generation) return null;
      if (this.now() - startedAt >= this.totalBudgetMs) return null;

      const res = await this.attemptOne(candidates[i], platform, musicInfo, quality, startedAt, gen, attempts, forceEmergency);
      if (res.ok) {
        return { url: res.url, providerId: res.providerId, quality: res.quality };
      }
    }

    return null;
  }

  private async attemptOne(
    providerId: string,
    platform: Platform,
    musicInfo: MusicInfo,
    quality: Quality,
    startedAt: number,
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
    const remainingBudget = Math.max(200, this.totalBudgetMs - (attemptStart - startedAt));
    const timeoutMs = Math.min(this.attemptTimeoutMs, remainingBudget);

    try {
      const url = await withTimeout(
        provider.resolveMusicUrl(platform, musicInfo, quality),
        timeoutMs,
        'attempt_timeout',
      );
      if (gen !== this.generation) {
        return { ok: false, providerId, quality, ms: this.now() - attemptStart, reason: 'superseded', cancelled: true };
      }

      const verify = await verifyPlayableUrl(url, this.lxRequest, {
        timeoutMs: Math.min(this.verifyTimeoutMs, Math.max(200, this.totalBudgetMs - (this.now() - startedAt))),
        minAudioBytes: this.minAudioBytes,
        enableStreamVerify: this.enableStreamVerify,
      });

      const ms = this.now() - attemptStart;
      if (verify.valid) {
        this.breaker.recordSuccess(providerId, platform);
        this.adaptive.record(providerId, platform, true, ms);
        attempts.push({ providerId, quality, ok: true, ms, reason: verify.reason });
        return { ok: true, url: url.trim(), providerId, quality, ms, reason: verify.reason };
      }

      this.recordFailureByKind(providerId, platform, verify.reason, ms);
      attempts.push({ providerId, quality, ok: false, ms, reason: verify.reason });
      return { ok: false, providerId, quality, ms, reason: verify.reason };
    } catch (err) {
      const ms = this.now() - attemptStart;
      const reason = err instanceof Error ? err.message : String(err);
      this.recordFailureByKind(providerId, platform, reason, ms);
      attempts.push({ providerId, quality, ok: false, ms, reason });
      return { ok: false, providerId, quality, ms, reason };
    }
  }

  private recordFailureByKind(providerId: string, platform: Platform, reason: string, ms: number): void {
    const kind = classifyFailure(reason);
    this.adaptive.record(providerId, platform, false, ms);
    if (kind === 'provider_fault') {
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
