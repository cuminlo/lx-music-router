# ADR 0001: Zero-Backend Static Bundle with Remote Route Hot-Reload

- **Status**: Accepted
- **Date**: 2026-12-08

## Context

LX Music custom sources run inside constrained JavaScript environments on both desktop (Electron isolated context) and mobile (React Native bridge). Users expect a single URL they can paste into LX Music's online import dialog without provisioning servers, managing reverse proxies, or relying on runtime `eval` / `new Function` (which may be blocked by Electron CSP or mobile JS sandboxes).

## Decision

1. Package the router and all bundled upstream Providers as a single self-contained ES2020 IIFE script (`dist/lx-music-router.js`) via static build-time closure wrapping—with zero `eval` or `new Function` calls in the emitted artifact.
2. Fetch a lightweight declarative route manifest (`dist/providers.json`) asynchronously on startup using `globalThis.lx.request`, falling back immediately to the embedded route snapshot when offline or timed out.
3. Expose an optional `@config_url` header override so users can point the router at their own custom manifest (e.g., a private GitHub Gist) without forking the codebase.

## Consequences

- **Positive**: Zero server cost, identical behavior across macOS/Windows/Linux desktop and Android mobile, and upstream priority re-ranking propagates without forcing users to re-import the script.
- **Negative**: Adding a brand-new upstream script whose code is not already bundled still requires rebuilding and re-importing (mitigated by `updateAlert` notifications).
- **Trade-off**: Bundling unmodified upstream scripts statically increases single-file size (~250–650 KB depending on included vendors), which remains well within LX Music's import limits.
