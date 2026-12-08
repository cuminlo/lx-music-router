import { describe, expect, it } from 'vitest';
import { AdaptiveStats } from '../src/core/adaptive-stats.js';

describe('AdaptiveStats', () => {
  it('returns default 1500ms hedge delay during cold start (< 5 successes)', () => {
    const stats = new AdaptiveStats();
    stats.record('a', 'kw', true, 200);
    stats.record('a', 'kw', true, 250);
    expect(stats.getHedgeDelayMs('a', 'kw')).toBe(1500);
  });

  it('calibrates hedge delay using P90 * 1.15 clamped to [800, 2200] ms', () => {
    const stats = new AdaptiveStats();
    // Fast provider -> P90 around 300ms -> 300 * 1.15 = 345 -> clamped to 800ms
    for (const ms of [180, 200, 250, 280, 300]) {
      stats.record('fast', 'kw', true, ms);
    }
    expect(stats.getHedgeDelayMs('fast', 'kw')).toBe(800);

    // Medium-slow provider -> P90 = 1400 -> 1400 * 1.15 = 1610ms
    for (const ms of [900, 1100, 1200, 1300, 1400]) {
      stats.record('slow', 'kg', true, ms);
    }
    expect(stats.getHedgeDelayMs('slow', 'kg')).toBe(1610);

    // Very slow provider -> P90 = 2500 -> clamped to 2200ms
    for (const ms of [2000, 2100, 2200, 2400, 2500]) {
      stats.record('turtle', 'tx', true, ms);
    }
    expect(stats.getHedgeDelayMs('turtle', 'tx')).toBe(2200);
  });

  it('dynamically re-ranks unpinned providers by runtime stats while keeping pinned providers first', () => {
    const stats = new AdaptiveStats();
    // B performs great, A fails repeatedly, grass is pinned
    for (let i = 0; i < 4; i += 1) {
      stats.record('A', 'kw', false, 2000);
      stats.record('B', 'kw', true, 200);
    }

    const ranked = stats.rankProviders('kw', ['A', 'B', 'grass'], new Set(['grass']));
    expect(ranked).toEqual(['grass', 'B', 'A']);
  });
});
