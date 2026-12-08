import { describe, expect, it } from 'vitest';
import { CircuitBreaker, isHardFailureReason } from '../src/core/circuit-breaker.js';

describe('CircuitBreaker', () => {
  it('identifies hard failure reasons', () => {
    expect(isHardFailureReason('http_404')).toBe(true);
    expect(isHardFailureReason('http_502')).toBe(true);
    expect(isHardFailureReason('trial_clip(181KB)')).toBe(true);
    expect(isHardFailureReason('attempt_timeout')).toBe(false);
  });

  it('isolates failures per (provider, platform)', () => {
    const cb = new CircuitBreaker();
    cb.recordFailure('xinghai', 'tx', 'http_403', { now: 1000 });

    expect(cb.canAttempt('xinghai', 'tx', 2000)).toBe('open');
    expect(cb.canAttempt('xinghai', 'wy', 2000)).toBe('closed');
  });

  it('requires softFailureThreshold consecutive soft failures to open', () => {
    const cb = new CircuitBreaker({ softFailureThreshold: 2 });
    expect(cb.recordFailure('a', 'kw', 'attempt_timeout', { isHardError: false, now: 1000 })).toBe('closed');
    expect(cb.canAttempt('a', 'kw', 1500)).toBe('closed');

    expect(cb.recordFailure('a', 'kw', 'attempt_timeout', { isHardError: false, now: 2000 })).toBe('open');
    expect(cb.canAttempt('a', 'kw', 2500)).toBe('open');
  });

  it('transitions to half-open after cooldown and resets on success', () => {
    const cb = new CircuitBreaker({ backoffScheduleMs: [3000, 6000] });
    cb.recordFailure('a', 'kw', 'http_500', { now: 10_000 });

    expect(cb.canAttempt('a', 'kw', 12_999)).toBe('open');
    expect(cb.canAttempt('a', 'kw', 13_000)).toBe('half-open');

    // Only one concurrent half-open probe allowed
    expect(cb.markProbeStarted('a', 'kw', 13_000)).toBe(true);
    expect(cb.canAttempt('a', 'kw', 13_001)).toBe('open');

    // Success resets circuit and backoff level
    cb.recordSuccess('a', 'kw');
    expect(cb.canAttempt('a', 'kw', 13_002)).toBe('closed');
    expect(cb.getSnapshot('a', 'kw', 13_002).backoffLevel).toBe(0);
  });

  it('escalates exponential backoff when half-open probe fails', () => {
    const cb = new CircuitBreaker({ backoffScheduleMs: [3000, 6000, 12000] });
    cb.recordFailure('a', 'kw', 'http_500', { now: 0 });
    expect(cb.getSnapshot('a', 'kw', 100).cooldownUntil).toBe(3000);

    // Probe fails at t = 3000 -> escalates to 6000ms
    cb.recordFailure('a', 'kw', 'http_500', { now: 3000 });
    expect(cb.getSnapshot('a', 'kw', 3100).backoffLevel).toBe(1);
    expect(cb.getSnapshot('a', 'kw', 3100).cooldownUntil).toBe(9000);

    // Probe fails again at t = 9000 -> escalates to 12000ms
    cb.recordFailure('a', 'kw', 'http_500', { now: 9000 });
    expect(cb.getSnapshot('a', 'kw', 9100).backoffLevel).toBe(2);
    expect(cb.getSnapshot('a', 'kw', 9100).cooldownUntil).toBe(21000);
  });
});
