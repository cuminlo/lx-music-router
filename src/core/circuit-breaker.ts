import type { CircuitSnapshot, CircuitState, Platform } from './types.js';

export interface CircuitBreakerOptions {
  softFailureThreshold?: number;
  backoffScheduleMs?: readonly number[];
}

const DEFAULT_BACKOFF_MS: readonly number[] = [
  180_000, // 3m
  360_000, // 6m
  720_000, // 12m
  1_800_000, // 30m cap
];

interface InternalEntry {
  consecutiveFailures: number;
  backoffLevel: number;
  openedAt: number | null;
  cooldownUntil: number | null;
  halfOpenProbeInFlight: boolean;
  lastError: string | null;
}

const HARD_ERROR_RE = /\b(401|403|404|410|429|500|502|503|504|521)\b|http_(401|403|404|410|429|5\d\d)|trial|non_audio|bad_redirect|too_many_redirects|接口不存在|已失效/i;

export function isHardFailureReason(reason: string): boolean {
  return HARD_ERROR_RE.test(reason);
}

/**
 * Per-(Provider, Platform) circuit breaker supporting passive half-open recovery
 * back to higher-priority providers under a `first` failover policy.
 */
export class CircuitBreaker {
  private readonly entries = new Map<string, InternalEntry>();
  private readonly softFailureThreshold: number;
  private readonly backoffScheduleMs: readonly number[];

  constructor(options: CircuitBreakerOptions = {}) {
    this.softFailureThreshold = options.softFailureThreshold ?? 2;
    this.backoffScheduleMs = options.backoffScheduleMs ?? DEFAULT_BACKOFF_MS;
  }

  private key(providerId: string, platform: Platform): string {
    return `${providerId}:${platform}`;
  }

  private getOrCreate(key: string): InternalEntry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        consecutiveFailures: 0,
        backoffLevel: 0,
        openedAt: null,
        cooldownUntil: null,
        halfOpenProbeInFlight: false,
        lastError: null,
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  canAttempt(providerId: string, platform: Platform, now = Date.now()): CircuitState {
    const entry = this.entries.get(this.key(providerId, platform));
    if (!entry || entry.cooldownUntil === null) {
      return 'closed';
    }
    if (now < entry.cooldownUntil) {
      return 'open';
    }
    if (entry.halfOpenProbeInFlight) {
      return 'open';
    }
    return 'half-open';
  }

  markProbeStarted(providerId: string, platform: Platform, now = Date.now()): boolean {
    const state = this.canAttempt(providerId, platform, now);
    if (state === 'open') return false;
    if (state === 'half-open') {
      const entry = this.getOrCreate(this.key(providerId, platform));
      entry.halfOpenProbeInFlight = true;
    }
    return true;
  }

  recordSuccess(providerId: string, platform: Platform): void {
    const key = this.key(providerId, platform);
    const entry = this.getOrCreate(key);
    entry.consecutiveFailures = 0;
    entry.backoffLevel = 0;
    entry.openedAt = null;
    entry.cooldownUntil = null;
    entry.halfOpenProbeInFlight = false;
    entry.lastError = null;
  }

  recordFailure(
    providerId: string,
    platform: Platform,
    reason: string,
    options: { isHardError?: boolean; now?: number } = {},
  ): CircuitState {
    const now = options.now ?? Date.now();
    const isHard = options.isHardError ?? isHardFailureReason(reason);
    const key = this.key(providerId, platform);
    const entry = this.getOrCreate(key);

    entry.lastError = reason;
    entry.consecutiveFailures += 1;

    const wasHalfOpen = entry.cooldownUntil !== null && now >= entry.cooldownUntil;
    entry.halfOpenProbeInFlight = false;

    if (wasHalfOpen) {
      // Probe failed: escalate backoff and reopen immediately
      entry.backoffLevel = Math.min(entry.backoffLevel + 1, this.backoffScheduleMs.length - 1);
      entry.openedAt = now;
      entry.cooldownUntil = now + this.backoffScheduleMs[entry.backoffLevel];
      return 'open';
    }

    if (isHard || entry.consecutiveFailures >= this.softFailureThreshold) {
      entry.openedAt = now;
      entry.cooldownUntil = now + this.backoffScheduleMs[entry.backoffLevel];
      return 'open';
    }

    return 'closed';
  }

  getSnapshot(providerId: string, platform: Platform, now = Date.now()): CircuitSnapshot {
    const key = this.key(providerId, platform);
    const entry = this.entries.get(key);
    const state = this.canAttempt(providerId, platform, now);
    return {
      key,
      state,
      consecutiveFailures: entry?.consecutiveFailures ?? 0,
      backoffLevel: entry?.backoffLevel ?? 0,
      openedAt: entry?.openedAt ?? null,
      cooldownUntil: entry?.cooldownUntil ?? null,
      lastError: entry?.lastError ?? null,
    };
  }

  reset(): void {
    this.entries.clear();
  }
}
