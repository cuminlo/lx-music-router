# ADR 0004: Playability-First Dynamic Batch Race with a 500 ms Quality Grace Window

- **Status**: Accepted
- **Date**: 2026-12-08

## Context

End-to-end testing of `v2.0.x` revealed that strict quality-first serial/hedged traversal still left cold-cache track switches taking 6–9 seconds whenever lossless tiers missed across top providers. Re-centering the system around the user's true priority—**play reliably and fast first, then maximize audio quality**—required replacing quality-first tier traversal with capability-matched concurrent batches.

To set the grace window empirically rather than guessing, we benchmarked 20 real tracks from the user's library across all 5 platforms (`29` valid `flac` and `35` valid `128k` samples):
- `flac` latency: P50 = `327 ms`, P75 = `482 ms`, P90 = `1514 ms`.
- `128k` latency: P50 = `404 ms`, P75 = `674 ms`, P90 = `1110 ms`.
- Paired `T_flac - T_128k` deltas across 14 dual-available tracks: 5 resolved `flac` first, 7 delivered `flac` within `1–91 ms` after `128k`, and 2 exhibited `1361–1608 ms` tail stalls.

## Decision

1. **Dynamic Batch Race (`batchSize = 2`, `batchTimeoutMs = 2500`, `totalBudgetMs = 8000`, `maxBatches = 3`)**:
   - Rank healthy Providers dynamically for the requested Platform and race them in batches of 2.
   - Each Provider concurrently attempts its highest supported Quality not exceeding the user's requested tier; if that tier returns a `TrackMiss`, the same Provider immediately attempts `128k` within the remaining batch budget.
2. **500 ms Quality Grace Window**:
   - If the requested tier arrives first, return it immediately (`0 ms` wait).
   - If a lower tier (e.g., `128k`) arrives while another peer in the same batch is still in flight, wait up to `500 ms` (covering >85% of paired lossless arrivals including P75 jitter while capping worst-case tail stall), upgrading if a better verified tier arrives or returning the playable `128k` link as soon as the window expires.
3. **10-Minute Half-Life Time-Decayed EWMA Ranking (65% Playability / 20% Speed / 15% Quality)**:
   - Decay historical outcomes exponentially (`halfLife = 600_000 ms`) so primary tiering automatically adapts to time-of-day upstream shifts without background polling traffic.

## Consequences

- **Positive**: Dramatically lowers worst-case playback latency (capped at 2.5s per batch / 8s total), preserves lossless quality for the ~86% of tracks where `flac` arrives within 500 ms, and eliminates cross-tier waiting penalties.
- **Negative**: Consumes up to 2 concurrent upstream requests per batch (bounded to avoid rate-limiting public APIs).
