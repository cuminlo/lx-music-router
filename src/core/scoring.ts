import { PLATFORMS, type Platform, type ProbeMetrics, type ProviderScore, type RouteTable } from './types.js';

export function percentile95(values: readonly number[]): number {
  if (values.length === 0) return 5000;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return sorted[idx];
}

/**
 * Computes a 0..100 composite score:
 * - 50% playable success rate
 * - 25% high-quality (flac/320k) delivery rate
 * - 15% P95 latency score (0ms -> 100, >= 4000ms -> 0)
 * - 10% historical stability rate
 */
export function scoreProvider(metrics: ProbeMetrics): ProviderScore {
  const total = Math.max(metrics.totalAttempts, 1);
  const successRate = metrics.successCount / total;
  const highQualityRate = metrics.successCount > 0
    ? metrics.highQualityCount / metrics.totalAttempts
    : 0;
  const p95LatencyMs = metrics.latenciesMs.length > 0 ? percentile95(metrics.latenciesMs) : 5000;
  const latencyScore = successRate > 0 ? Math.max(0, Math.min(1, 1 - p95LatencyMs / 4000)) : 0;
  const stabilityRate = Math.max(0, Math.min(1, metrics.stabilityRate));

  const rawScore =
    successRate * 50 +
    highQualityRate * 25 +
    latencyScore * 15 +
    stabilityRate * 10;

  return {
    providerId: metrics.providerId,
    platform: metrics.platform,
    score: Math.round(rawScore * 100) / 100,
    successRate: Math.round(successRate * 1000) / 1000,
    highQualityRate: Math.round(highQualityRate * 1000) / 1000,
    p95LatencyMs: Math.round(p95LatencyMs),
    stabilityRate: Math.round(stabilityRate * 1000) / 1000,
    pinnedRank: metrics.pinnedRank,
  };
}

/**
 * Builds per-platform route priority chains, respecting `disabled` exclusions
 * and explicit `pinnedRank` overrides ahead of automatic benchmark score order.
 */
export function buildRouteTable(
  allMetrics: readonly ProbeMetrics[],
): { routes: RouteTable; scores: Record<Platform, ProviderScore[]> } {
  const routes: RouteTable = { kw: [], kg: [], tx: [], wy: [], mg: [] };
  const scores: Record<Platform, ProviderScore[]> = { kw: [], kg: [], tx: [], wy: [], mg: [] };

  for (const pf of PLATFORMS) {
    const items = allMetrics.filter((m) => m.platform === pf && !m.disabled);
    const scored = items.map((m) => scoreProvider(m));

    scored.sort((a, b) => {
      const pinA = a.pinnedRank ?? Number.POSITIVE_INFINITY;
      const pinB = b.pinnedRank ?? Number.POSITIVE_INFINITY;
      if (pinA !== pinB) return pinA - pinB;
      if (b.score !== a.score) return b.score - a.score;
      return a.p95LatencyMs - b.p95LatencyMs;
    });

    scores[pf] = scored;
    routes[pf] = scored.map((s) => s.providerId);
  }

  return { routes, scores };
}
