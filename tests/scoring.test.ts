import { describe, expect, it } from 'vitest';
import { buildRouteTable, scoreProvider } from '../src/core/scoring.js';
import type { ProbeMetrics } from '../src/core/types.js';

describe('scoring and route ranking', () => {
  it('weights success rate (50%), high quality (25%), P95 latency (15%), and stability (10%)', () => {
    const m: ProbeMetrics = {
      providerId: 'xinghai',
      platform: 'wy',
      successCount: 2,
      totalAttempts: 2,
      highQualityCount: 2,
      latenciesMs: [400, 400],
      stabilityRate: 1,
    };
    const s = scoreProvider(m);
    // 50 + 25 + (1 - 400/4000)*15 + 10 = 98.5
    expect(s.score).toBe(98.5);
  });

  it('respects manual pin overrides ahead of higher benchmark scores and skips disabled providers', () => {
    const metrics: ProbeMetrics[] = [
      {
        providerId: 'xinghai',
        platform: 'kw',
        successCount: 2,
        totalAttempts: 2,
        highQualityCount: 2,
        latenciesMs: [200, 250],
        stabilityRate: 1,
      },
      {
        providerId: 'grass',
        platform: 'kw',
        successCount: 0,
        totalAttempts: 2,
        highQualityCount: 0,
        latenciesMs: [],
        stabilityRate: 0,
        pinnedRank: 1,
      },
      {
        providerId: 'bad',
        platform: 'kw',
        successCount: 2,
        totalAttempts: 2,
        highQualityCount: 2,
        latenciesMs: [100, 100],
        stabilityRate: 1,
        disabled: true,
      },
    ];

    const { routes } = buildRouteTable(metrics);
    expect(routes.kw).toEqual(['grass', 'xinghai']);
  });
});
