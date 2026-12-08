# Domain Glossary

Canonical terminology for `lx-music-router`.

---

## Platform

A music catalog ecosystem supported by LX Music (`kw`, `kg`, `tx`, `wy`, `mg`). Each Platform maintains its own independent routing order and health state.

## Quality

An audio encoding tier requested by LX Music (`128k`, `320k`, `flac`, `flac24bit`, `hires`, `atmos`, `atmos_plus`, `master`). Ordered from highest to lowest fidelity.

## Provider

An upstream music-resolution source capable of resolving a song identifier on one or more Platforms into a playable audio stream URL. A Provider may be a community custom-source script wrapped via a Virtual LX Host or a direct adapter.

## Adapter

A translation boundary that normalizes a specific Provider's native request, authentication, and response conventions into the router's uniform Provider contract.

## Route

The ordered list of Providers assigned to a single Platform. Providers are ranked dynamically by recent playability, latency, and quality unless explicitly pinned.

## Circuit

The per-`(Provider, Platform)` health state machine (`closed`, `open`, `half-open`) that isolates failures on one Platform without penalizing the same Provider on healthy Platforms, and enables automatic recovery back to healthy Providers.

## TrackMiss

A song-specific miss—such as missing catalog entry, missing quality tier, or a 30-second preview clip—where the Provider service itself remains healthy. A TrackMiss skips to fallback without tripping the Provider's Circuit.

## ProviderFault

A service-level failure—such as timeout, network error, HTTP 4xx/5xx server error, rate limiting, fake 200 non-audio payload, or broken redirect—that indicates upstream degradation and counts toward tripping the `(Provider, Platform)` Circuit.

## Dynamic Batch Race

A scheduling strategy that partitions healthy Providers into small dynamic tiers (default batch size 2) and races each batch concurrently by each Provider's highest eligible Quality, maximizing playback success and speed without flooding public upstreams.

## Quality Grace Window

A bounded waiting period (default 500 ms) triggered when a fallback-tier stream (e.g., `128k`) arrives before an in-flight higher-tier stream (`flac`/`320k`) within the same batch; if a higher-tier stream passes verification before the window closes, it upgrades playback, otherwise playback begins immediately.

## Time-Decayed EWMA

An exponentially weighted moving average with a 10-minute half-life tracking `(Provider, Platform)` playability (65%), latency (20%), and delivered quality (15%) so routing automatically adapts to time-of-day upstream fluctuations.

## Request Generation

A monotonically increasing identifier assigned to each user playback request so that rapid track skipping immediately cancels stale batch attempts.

## Virtual LX Host

An isolated host capability facade exposed to an unmodified upstream custom-source script so its lifecycle registration, HTTP requests, crypto utilities, and logging are safely captured and orchestrated by the router.

## Probe

An active or passive verification check—either a stream validation check during playback to reject trial clips and fake relays, or an offline multi-platform benchmark run used to seed initial Provider scores.
