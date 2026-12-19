# M14U system guide

Start here to find the code that owns a screen, an API request, or playback. Read [Architecture](ARCHITECTURE.md) to trace a request across those boundaries.

## App and services

- [Music gateway](MUSIC-GATEWAY.md): typed Home data, provider paging, app composition, and persistent user playlists.

- [Shared app](../m14u/web/src/README.md): React pages, components, and state used by Pages and Android's Capacitor WebView.
- [Catalog client](../m14u/web/src/services/catalog/README.md) and [catalog Worker](../m14u/web/src/backend/README.md): The client selects a catalog and calls the APIs. The Worker handles catalog requests and hosts signed Android resolver files. It does not run the Android resolver.
- [JioSaavn](jiosaavn/README.md): The app uses Vercel (Mumbai `bom1`) as primary for metadata and audio, Cloudflare Worker `m14u-api` (`/api/jiosaavn/*`) for metadata failover and a second audio redirect, and Render for audio fallback (audio-only by default; `M14U_RENDER_AUDIO_ONLY=false` restores its metadata routes). This guide links the shared service, the legacy deployable folders, and the code that calls them.
- [Why the mobile app avoids web playback errors](WHY-MOBILE-APP.md): Explains browser cold starts / extraction limits vs on-device Android playback.
- [Playback](../m14u/web/src/lib/modules/playback/README.md): Queue edits, browser player coordination, and the Android bridge. See the [resolver code](../m14u/web/src/lib/modules/resolver/README.md) for YouTube stream resolution.
- [Android](../m14u/android/README.md): Capacitor plugins, the native playback service, and Media3. [iOS readiness](IOS-READINESS.md) records what a future iOS app would need. There is no iOS app in this repo.

## Run, release, and maintain

- [Setup](SETUP.md): Local development, environment variables, and hosting configuration.
- [Android guide](CAPACITOR.md) and [signed resolver guide](LIVE-RESOLVER-SETUP.md): APKs, device checks, signing, and resolver updates.
- [Console API](CONSOLE-API.md) and [console internals](CONSOLE-API-INTERNALS.md): Use or change the `window.m14u` testing commands.
- [Scripts](../m14u/scripts/README.md) and [workflows](../.github/workflows/): Local checks and release automation.
- [Maintenance](MAINTENANCE.md) and [agent guide](../m14u/AGENTS.md): Cross-layer changes, credentials, and verification rules. [Agent tooling](../.agents/README.md) lives at the repository root.

## Proposed changes

- [Unified Music Gateway adoption](MUSIC-GATEWAY-PLAN.md) covers capability routing, callers, Android recovery, recording links, and verification.
- [Platform boundary migration](PLATFORM-BOUNDARY-PLAN.md) records playback, resolver, and catalog ownership and the bundle measurements.
- [Home and music gateway audit issues](HOME-AUDIT-ISSUES.md): numbered findings, evidence, locations, and completion criteria from the 2026-12-10 session audit. Recheck status before fixing an item.

## Historical notes

[Research and past audits](research/README.md) record behavior at the time of investigation. Use the current source and guides above for how the app works today.
