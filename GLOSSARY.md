# Domain Glossary

Canonical terminology for `lx-music-router`.

---

## Platform

A music catalog ecosystem supported by LX Music (`kw`, `kg`, `tx`, `wy`, `mg`). Each Platform maintains its own independent routing order and health state.

## Quality

An audio encoding tier requested by LX Music (`128k`, `320k`, `flac`, `flac24bit`, `hires`, `atmos`, `atmos_plus`, `master`). Ordered from highest to lowest fidelity for downgrade fallback.

## Provider

An upstream music-resolution source capable of resolving a song identifier on one or more Platforms into a playable audio stream URL. A Provider may be a community custom-source script wrapped via a Virtual LX Host or a direct adapter.

## Adapter

A translation boundary that normalizes a specific Provider's native request, authentication, and response conventions into the router's uniform Provider contract.

## Route

The ordered list of Providers assigned to a single Platform. Higher-ranked Providers are preferred whenever healthy, subject to adaptive runtime re-ranking unless pinned.

## Circuit

The per-`(Provider, Platform)` health state machine (`closed`, `open`, `half-open`) that isolates failures on one Platform without penalizing the same Provider on healthy Platforms, and enables automatic recovery back to higher-priority Providers.

## TrackMiss

A song-specific miss—such as missing catalog entry, missing quality tier, or a 30-second preview clip—where the Provider service itself remains healthy. A TrackMiss skips to the next candidate without tripping the Provider's Circuit.

## ProviderFault

A service-level failure—such as timeout, network error, HTTP 4xx/5xx server error, rate limiting, fake 200 non-audio payload, or broken redirect—that indicates upstream degradation and counts toward tripping the `(Provider, Platform)` Circuit.

## Hedged Request

A tail-latency mitigation strategy that dispatches a secondary backup Provider if the primary Provider fails to deliver a verified stream URL within a dynamically calibrated P90 latency threshold.

## Adaptive Routing

Runtime priority adjustment based on a sliding window of recent `(Provider, Platform)` resolution success rates and latencies, complementing offline benchmark scores while preserving explicit user pins.

## Tier Pruning

The bounding of fallback depth on higher Quality tiers so the router drops to a lower Quality tier promptly instead of scanning every long-tail Provider at an unavailable lossless tier.

## Request Generation

A monotonically increasing identifier assigned to each user playback request so that rapid track skipping immediately cancels stale fallback attempts.

## Quality Downgrade

The fallback progression that exhausts eligible healthy Providers at the requested Quality before stepping down one Quality tier and retrying.

## Virtual LX Host

An isolated host capability facade exposed to an unmodified upstream custom-source script so its lifecycle registration, HTTP requests, crypto utilities, and logging are safely captured and orchestrated by the router.

## Probe

An active or passive verification check—either a stream validation check during playback to reject trial clips and fake relays, or an offline multi-platform benchmark run used to score and rank Providers.
