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

The ordered list of Providers assigned to a single Platform under a `first` failover policy. Higher-ranked Providers are always preferred whenever healthy.

## Circuit

The per-`(Provider, Platform)` health state machine (`closed`, `open`, `half-open`) that isolates failures on one Platform without penalizing the same Provider on healthy Platforms, and enables automatic recovery back to higher-priority Providers.

## Quality Downgrade

The fallback progression that exhausts all healthy Providers at the requested Quality before stepping down one Quality tier and retrying the Route from the top.

## Virtual LX Host

An isolated host capability facade exposed to an unmodified upstream custom-source script so its lifecycle registration, HTTP requests, crypto utilities, and logging are safely captured and orchestrated by the router.

## Probe

An active or passive verification check—either a lightweight stream-size verification during playback to reject trial clips and dead links, or an offline multi-platform benchmark run used to score and rank Providers.
