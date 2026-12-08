import type { Platform } from './types.js';

interface Sample {
  ok: boolean;
  latencyMs: number;
}

export interface AdaptiveStatsOptions {
  windowSize?: number;
  defaultHedgeDelayMs?: number;
  minHedgeDelayMs?: number;
  maxHedgeDelayMs?: number;
  minSamplesForHedge?: number;
  minSamplesForRank?: number;
}

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

/**
 * Tracks a sliding window of recent (Provider, Platform) outcomes to compute
 * dynamic P90 hedge delays and runtime adaptive provider ordering.
 */
export class AdaptiveStats {
  private readonly history = new Map<string, Sample[]>();
  private readonly windowSize: number;
  private readonly defaultHedgeDelayMs: number;
  private readonly minHedgeDelayMs: number;
  private readonly maxHedgeDelayMs: number;
  private readonly minSamplesForHedge: number;
  private readonly minSamplesForRank: number;

  constructor(options: AdaptiveStatsOptions = {}) {
    this.windowSize = options.windowSize ?? 20;
    this.defaultHedgeDelayMs = options.defaultHedgeDelayMs ?? 1500;
    this.minHedgeDelayMs = options.minHedgeDelayMs ?? 800;
    this.maxHedgeDelayMs = options.maxHedgeDelayMs ?? 2200;
    this.minSamplesForHedge = options.minSamplesForHedge ?? 5;
    this.minSamplesForRank = options.minSamplesForRank ?? 3;
  }

  private key(providerId: string, platform: Platform): string {
    return `${providerId}:${platform}`;
  }

  record(providerId: string, platform: Platform, ok: boolean, latencyMs: number): void {
    const k = this.key(providerId, platform);
    let list = this.history.get(k);
    if (!list) {
      list = [];
      this.history.set(k, list);
    }
    list.push({ ok, latencyMs: Math.max(1, latencyMs) });
    if (list.length > this.windowSize) {
      list.shift();
    }
  }

  /**
   * Computes `clamp(round(P90 * 1.15), 800ms, 2200ms)` from successful latencies,
   * falling back to `defaultHedgeDelayMs` (1500ms) during cold start.
   */
  getHedgeDelayMs(providerId: string, platform: Platform): number {
    const list = this.history.get(this.key(providerId, platform));
    if (!list) return this.defaultHedgeDelayMs;

    const okLatencies = list.filter((s) => s.ok).map((s) => s.latencyMs);
    if (okLatencies.length < this.minSamplesForHedge) {
      return this.defaultHedgeDelayMs;
    }

    const p90 = percentile(okLatencies, 0.9);
    const scaled = Math.round(p90 * 1.15);
    return Math.max(this.minHedgeDelayMs, Math.min(this.maxHedgeDelayMs, scaled));
  }

  private getRuntimeScore(providerId: string, platform: Platform): number | null {
    const list = this.history.get(this.key(providerId, platform));
    if (!list || list.length < this.minSamplesForRank) {
      return null;
    }
    const okCount = list.filter((s) => s.ok).length;
    const successRate = okCount / list.length;
    const okLatencies = list.filter((s) => s.ok).map((s) => s.latencyMs);
    const p90 = okLatencies.length > 0 ? percentile(okLatencies, 0.9) : 4000;
    const latencyScore = okCount > 0 ? Math.max(0, Math.min(1, 1 - p90 / 4000)) : 0;
    return successRate * 70 + latencyScore * 30;
  }

  /**
   * Re-orders eligible providers for a platform using runtime EWMA/window scores
   * when enough samples exist, while keeping pinned providers strictly ahead.
   */
  rankProviders(
    platform: Platform,
    baseOrder: readonly string[],
    pinnedIds: ReadonlySet<string> = new Set(),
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
      const sa = this.getRuntimeScore(a, platform);
      const sb = this.getRuntimeScore(b, platform);
      if (sa !== null && sb !== null && Math.abs(sb - sa) >= 1) {
        return sb - sa;
      }
      // If one has proven bad runtime stats (<50%) while the other is untested, let untested try first
      if (sa !== null && sb === null && sa < 35) return 1;
      if (sb !== null && sa === null && sb < 35) return -1;
      return (indexMap.get(a) ?? 0) - (indexMap.get(b) ?? 0);
    });

    return [...pinned, ...unpinned];
  }
}
