import { describe, expect, it } from 'vitest';
import { TtlCache } from '../src/core/ttl-cache.js';

describe('TtlCache', () => {
  it('returns cached values within TTL and expires afterwards', () => {
    const cache = new TtlCache<string>(5000, 3);
    cache.set('k1', 'v1', 1000);

    expect(cache.get('k1', 4000)).toBe('v1');
    expect(cache.get('k1', 6000)).toBeUndefined();
  });

  it('evicts oldest entry when maxSize is reached', () => {
    const cache = new TtlCache<string>(5000, 2);
    cache.set('k1', 'v1', 1000);
    cache.set('k2', 'v2', 1001);
    cache.set('k3', 'v3', 1002);

    expect(cache.get('k1', 1003)).toBeUndefined();
    expect(cache.get('k2', 1003)).toBe('v2');
    expect(cache.get('k3', 1003)).toBe('v3');
  });
});
