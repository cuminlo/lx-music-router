# ADR 0003: Adaptive Hedged Routing, Failure Taxonomy, and Tier Pruning

- **Status**: Accepted
- **Date**: 2026-12-08

## Context

Real-world testing of `v1.0.x` surfaced four limitations of static serial `first` failover:
1. Treating a single song's absence or 30-second preview clip (`TrackMiss`) identically to an upstream outage (`ProviderFault`) unfairly trips healthy primary Providers on subsequent tracks.
2. Serial waiting for a slow primary Provider (up to 4 seconds) degrades perceived track-switching responsiveness, whereas a fixed hedge delay risks firing excessive duplicate requests against slower-but-healthy primaries.
3. Exhausting a long tail of 9–11 Providers at every high-quality tier before stepping down to `128k` inflates worst-case playback delay.
4. Running automated route overrides from overseas GitHub Actions runners risks misclassifying mainland China music APIs due to geo-blocking, and bundling oversized rate-limited vendors bloats mobile script loading.

## Decision

1. **Failure Taxonomy (`TrackMiss` vs `ProviderFault`)**: Only `ProviderFault` events advance or open the `(Provider, Platform)` `Circuit`. `TrackMiss` events skip the current candidate immediately without penalizing other songs.
2. **Dynamic P90 Hedged Requests + Sliding-Window Adaptive Ranking**:
   - Dispatch the primary Provider first; if unresolved after `clamp(round(P90 * 1.15), 800ms, 2200ms)` (default `1500ms` until 5 successful samples exist), race the second candidate and adopt the first verified result.
   - Maintain a 20-sample sliding window per `(Provider, Platform)` to dynamically adjust non-pinned candidate order once at least 3 samples are collected.
3. **High-Quality Tier Pruning + Rapid-Skip Cancellation + Short TTL Cache**:
   - Limit non-`128k` quality tiers to the top 3 eligible healthy Providers before stepping down, reserving full-tail scanning for `128k`.
   - Assign a `Request Generation` token per `resolve()` call so rapid skipping aborts superseded loops.
   - Cache verified URLs in memory for 5 minutes (up to 200 entries).
4. **Operational Simplification**: Disable automated `git push` route overrides in GitHub Actions (manual benchmark dispatch only) and trim oversized/strictly rate-limited vendors (`sixyin`, `yuningxi`) from the default bundle.

## Consequences

- **Positive**: Faster track switching (~1–2 s worst-case tail on primary slowdowns), zero false circuit trips from missing catalog tracks, smaller single-file bundle, and immunity to overseas CI geo-blocking.
- **Negative**: Rare hedged races issue a second concurrent upstream request (~10% tail), and remote `providers.json` updates rely on intentional local benchmark pushes rather than unattended CI commits.
