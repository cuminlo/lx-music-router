# ADR 0002: `first` Failover Policy, Per-Platform Circuit Breaker, and Quality-First Fallback

- **Status**: Accepted
- **Date**: 2026-12-08

## Context

Public music source scripts fail asymmetrically: a Provider may return 404 or 30-second trial clips on `kw` while delivering genuine lossless `flac` on `wy` in under 200 ms. Simple round-robin rotation degrades sound quality, while provider-wide blacklisting unnecessarily drops healthy platforms.

## Decision

1. **`first` Priority Routing**: Every Platform maintains an independent ordered Route. Requests always try the highest-ranked healthy Provider first.
2. **Per-`(Provider, Platform)` Circuit Breaker**: Failures are tracked strictly by `(providerId, platform)`. Hard failures (HTTP 401/403/404/429/5xx or trial/dead-link rejection) trip the circuit immediately; soft failures trip after 2 consecutive misses. Open circuits skip in 0 ms and recover via exponential backoff (`3m -> 6m -> 12m -> 30m`) followed by passive `half-open` probing on the next user playback request—automatically switching back to the higher-priority Provider once it recovers.
3. **Quality-First Horizontal Fallback**: For a requested Quality, the router exhausts all eligible healthy Providers on that Platform before stepping down one tier (`flac24bit -> flac -> 320k -> 128k`). Cross-platform song substitution is left to LX Music's built-in source matching.
4. **Anti-Trial Stream Verification**: Candidate URLs undergo Level 1 format/trial-pattern validation and Level 2 `HEAD`/`Range` byte-length probing (`>= 500 KB`, 1.5s timeout fail-open on probe network timeout) so 30-second previews (~180 KB) trigger immediate fallback.

## Consequences

- **Positive**: Preserves maximum audio fidelity while shielding playback latency (4s per-attempt timeout, 12s total budget) and avoiding background polling traffic that triggers upstream rate limits.
- **Negative**: Recovery of a previously tripped primary Provider is discovered on the first user playback after cooldown expires, adding at most one attempt if it is still down.
