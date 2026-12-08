import { describe, expect, it } from 'vitest';
import { AdaptiveStats } from '../src/core/adaptive-stats.js';

describe('AdaptiveStats (10m half-life EWMA)', () => {
  it('scores playability (65%), speed (20%), and quality (15%) accurately', () => {
    const stats = new AdaptiveStats({ halfLifeMs: 600_000, latencyCapMs: 2500 });
    const now = 1_000_000;

    // flac at 250ms: 65 + (1 - 250/2500)*20 + 15 = 65 + 18 + 15 = 98
    stats.record('fast_flac', 'kw', true, 250, 'flac', now);
    expect(stats.getRuntimeScore('fast_flac', 'kw', now)).toBeCloseTo(98, 2);

    // 128k at 250ms: 65 + 18 + 0.2*15 = 86
    stats.record('fast_128', 'kw', true, 250, '128k', now);
    expect(stats.getRuntimeScore('fast_128', 'kw', now)).toBeCloseTo(86, 2);
  });

  it('decays old failures exponentially over time so recovered providers climb back up', () => {
    const stats = new AdaptiveStats({ halfLifeMs: 600_000 });
    const t0 = 0;

    // A failed 30 minutes ago (3 half-lives -> weight 0.125 each)
    stats.record('A', 'wy', false, 2000, 'flac', t0);
    stats.record('A', 'wy', false, 2000, 'flac', t0 + 1000);

    // At t0 + 10s, A is heavily penalized below B
    stats.record('B', 'wy', true, 400, '320k', t0 + 5000);
    expect(stats.rankProviders('wy', ['A', 'B'], new Set(), t0 + 10_000)).toEqual(['B', 'A']);

    // 30 minutes later: A succeeds twice quickly with flac, while B slowed down
    const tLater = t0 + 1_800_000;
    stats.record('A', 'wy', true, 150, 'flac', tLater);
    stats.record('A', 'wy', true, 160, 'flac', tLater + 100);
    stats.record('B', 'wy', true, 1800, '128k', tLater);
    stats.record('B', 'wy', true, 1800, '128k', tLater + 100);

    expect(stats.rankProviders('wy', ['A', 'B'], new Set(), tLater + 1000)).toEqual(['A', 'B']);
  });

  it('keeps pinned providers ahead regardless of runtime score', () => {
    const stats = new AdaptiveStats();
    const now = 10_000;
    stats.record('grass', 'kw', false, 2000, '128k', now);
    stats.record('qingliang', 'kw', true, 120, 'flac', now);

    expect(stats.rankProviders('kw', ['qingliang', 'grass'], new Set(['grass']), now + 10)).toEqual([
      'grass',
      'qingliang',
    ]);
  });
});
