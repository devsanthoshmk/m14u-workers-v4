# M14U system guide

Start here to find the code that owns a screen, an API request, or playback. Read [Architecture](ARCHITECTURE.md) to trace a request across those boundaries.

## App and services

- [Shared app](../web/src/README.md): React pages, components, and state used by Pages and Android's Capacitor WebView.
- [Catalog client](../web/src/services/catalog/README.md) and [catalog Worker](../web/src/backend/README.md): The client selects a catalog and calls the APIs. The Worker handles catalog requests and hosts signed Android resolver files. It does not run the Android resolver.
- [JioSaavn](jiosaavn/README.md): The app uses Vercel as primary for both search and audio, with Render as fallback for both. This guide links to both deployable folders and the code that calls them.
- [Why the mobile app avoids web playback errors](WHY-MOBILE-APP.md): Explains browser cold starts / extraction limits vs on-device Android playback.
- [Playback](../web/src/lib/modules/playback/README.md): Queue edits, browser player coordination, and the Android bridge. See the [resolver code](../web/src/lib/modules/resolver/README.md) for YouTube stream resolution.
- [Android](../android/README.md): Capacitor plugins, the native playback service, and Media3. [iOS readiness](IOS-READINESS.md) records what a future iOS app would need. There is no iOS app in this repo.

## Run, release, and maintain

- [Setup](SETUP.md): Local development, environment variables, and hosting configuration.
- [Android guide](CAPACITOR.md) and [signed resolver guide](LIVE-RESOLVER-SETUP.md): APKs, device checks, signing, and resolver updates.
- [Console API](CONSOLE-API.md) and [console internals](CONSOLE-API-INTERNALS.md): Use or change the `window.m14u` testing commands.
- [Scripts](../scripts/README.md) and [workflows](../../.github/workflows/): Local checks and release automation.
- [Netlify](../netlify/AGENTS.md): Separate search-suggestions compatibility endpoint, outside the Pages and Worker setup.
- [Maintenance](MAINTENANCE.md) and [agent guide](../AGENTS.md): Cross-layer changes, credentials, and verification rules. [Agent tooling](../../.agents/README.md) lives at the repository root.

## Historical notes

[Research and past audits](research/README.md) record behavior at the time of investigation. Use the current source and guides above for how the app works today.
