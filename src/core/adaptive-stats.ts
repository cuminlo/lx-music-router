import { QUALITY_ORDER, type Platform, type Quality } from './types.js';

interface Sample {
  ok: boolean;
  latencyMs: number;
  quality: Quality;
  ts: number;
}

export interface AdaptiveStatsOptions {
  windowSize?: number;
  halfLifeMs?: number;
  latencyCapMs?: number;
}

function qualityScore(q: Quality): number {
  const idx = QUALITY_ORDER.indexOf(q);
  if (idx === -1) return 0.2;
  if (idx <= QUALITY_ORDER.indexOf('flac')) return 1.0; // flac, flac24bit, hires, atmos, master
  if (q === '320k') return 0.6;
  return 0.2;
}

/**
 * Tracks a bounded sliding window of `(Provider, Platform)` outcomes weighted by
 * exponential time decay (10-minute half-life by default) to rank providers for
 * playability first (65%), response speed (20%), and delivered quality (15%).
 */
export class AdaptiveStats {
  private readonly history = new Map<string, Sample[]>();
  private readonly windowSize: number;
  private readonly halfLifeMs: number;
  private readonly latencyCapMs: number;

  constructor(options: AdaptiveStatsOptions = {}) {
    this.windowSize = options.windowSize ?? 20;
    this.halfLifeMs = options.halfLifeMs ?? 600_000;
    this.latencyCapMs = options.latencyCapMs ?? 2500;
  }

  private key(providerId: string, platform: Platform): string {
    return `${providerId}:${platform}`;
  }

  record(
    providerId: string,
    platform: Platform,
    ok: boolean,
    latencyMs: number,
    quality: Quality = '128k',
    now = Date.now(),
  ): void {
    const k = this.key(providerId, platform);
    let list = this.history.get(k);
    if (!list) {
      list = [];
      this.history.set(k, list);
    }
    list.push({
      ok,
      latencyMs: Math.max(1, latencyMs),
      quality,
      ts: now,
    });
    if (list.length > this.windowSize) {
      list.shift();
    }
  }

  /**
   * Computes a 0..100 time-decayed score:
   * - 65% playability success rate
   * - 20% response speed (0ms -> 20, >= latencyCapMs -> 0)
   * - 15% delivered audio quality tier
   */
  getRuntimeScore(providerId: string, platform: Platform, now = Date.now()): number | null {
    const list = this.history.get(this.key(providerId, platform));
    if (!list || list.length === 0) {
      return null;
    }

    let totalWeight = 0;
    let okWeight = 0;
    let qualityWeightedSum = 0;
    let latencyWeightedSum = 0;

    for (const s of list) {
      const ageMs = Math.max(0, now - s.ts);
      const w = Math.pow(0.5, ageMs / this.halfLifeMs);
      totalWeight += w;
      if (s.ok) {
        okWeight += w;
        qualityWeightedSum += w * qualityScore(s.quality);
        latencyWeightedSum += w * s.latencyMs;
      }
    }

    if (totalWeight < 0.05) {
      return null;
    }

    const playabilityRate = okWeight / totalWeight;
    const avgQuality = okWeight > 0 ? qualityWeightedSum / totalWeight : 0;
    const avgLatency = okWeight > 0 ? latencyWeightedSum / okWeight : this.latencyCapMs;
    const speedScore = okWeight > 0
      ? Math.max(0, Math.min(1, 1 - avgLatency / this.latencyCapMs))
      : 0;

    return playabilityRate * 65 + speedScore * 20 + avgQuality * 15;
  }

  /**
   * Ranks eligible providers for a platform using time-decayed runtime scores
   * while preserving explicit user `pinnedIds` strictly ahead.
   */
  rankProviders(
    platform: Platform,
    baseOrder: readonly string[],
    pinnedIds: ReadonlySet<string> = new Set(),
    now = Date.now(),
  ): string[] {
    const pinned: string[] = [];
    const unpinned: string[] = [];

    for (const id of baseOrder) {
      if (pinnedIds.has(id)) {
        pinned.push(id);
      } else {
        unpinned.push(id);
      }
    }

    const indexMap = new Map<string, number>();
    unpinned.forEach((id, i) => indexMap.set(id, i));

    unpinned.sort((a, b) => {
      const lenA = this.history.get(this.key(a, platform))?.length ?? 0;
      const lenB = this.history.get(this.key(b, platform))?.length ?? 0;
      const sa = lenA >= 2 ? this.getRuntimeScore(a, platform, now) : null;
      const sb = lenB >= 2 ? this.getRuntimeScore(b, platform, now) : null;
      if (sa !== null && sb !== null && Math.abs(sb - sa) >= 1) {
        return sb - sa;
      }
      // Demote proven failing providers (< 40 score across >=2 samples) below untested ones
      if (sa !== null && sb === null && sa < 40) return 1;
      if (sb !== null && sa === null && sb < 40) return -1;
      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });

    return [...pinned, ...unpinned];
  }
}
