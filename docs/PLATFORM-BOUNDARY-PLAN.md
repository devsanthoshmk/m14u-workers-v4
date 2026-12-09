# Platform boundary migration proposal

This proposal needs maintainer review before implementation or adoption as an agent rule.

## Current ownership

- [Player store](../m14u/web/src/stores/playerStore.ts) exposes shared actions and snapshots, creates the browser audio element, and selects Android behavior through platform and capability checks. It also applies queue policies such as selection deduplication.
- [Native bridge](../m14u/web/src/lib/modules/playback/nativeBridge.ts) already owns serialized plugin calls, queue generations, lookahead delivery, and reconnection to native snapshots. [PlaybackService](../m14u/android/app/src/main/java/dev/m14u/app/PlaybackService.kt) owns Android playback and system controls.
- [Queue helpers](../m14u/web/src/lib/modules/playback/queue.ts) already accept values and options. [Catalog policy](../m14u/web/src/services/catalog/policy.ts) resolves runtime-specific catalog choices. [Track resolution](../m14u/web/src/lib/modules/resolveTrack.ts) can return a direct stream or a track reference for native resolution.
- The [Capacitor shell](CAPACITOR.md) loads the deployed Pages bundle. An installed APK can therefore receive new JavaScript while retaining its original native ABI.

## Proposed sequence

1. **Capture current behavior.** Extend existing playback orchestration coverage where necessary for browser and Android queue selection, duplicate rows, stale completion after Clear or reselection, active playback during queue edits, and v1, older v2, and current v2 capabilities. Establish a baseline for browser entry size and time to first playback. Record the installed APK versions used for the native checks.
2. **Move browser media I/O behind a typed transport.** Move the audio element, media events, and browser source loading into a browser implementation. Reuse the existing native bridge for the Android implementation. Keep store actions and snapshots stable. Choose the implementation at app composition. Let each implementation expose its actual capabilities, including native ownership of audio and background auto-advance, through typed values. Keep Media3 authoritative for Android.
3. **Extract platform choices from shared orchestration.** Pass queue policy and capability values into the shared store or coordinator. Keep queue identity, selection, cancellation, and normalized state in shared code. Let adapters translate native queue payloads and browser media events. Preserve Android's row-scoped F1 fallback and session-scoped F3 recovery, including saved track IDs and stale completion guards.
4. **Apply the boundary to catalog and resolver entry points.** Centralize runtime selection for catalog policy and keep it distinct from stream transport selection. Preserve browser catalog preferences and Android YouTube defaults with the guarded JioSaavn fallback. Keep Capacitor HTTP, DOM APIs, and plugin calls in runtime-facing modules. Keep native-only dependencies behind their existing lazy paths. Leave the Worker, Vercel, and Render contracts in their own deployment adapters.
5. **Enforce the boundary after migration.** Agree on which files form the platform-independent layer. Add a targeted dependency check for that layer so it stays free of platform detection, Capacitor imports, browser media globals, and concrete runtime adapters. Test adapters independently and use the existing shared behavior tests with injected dependencies. Then update scoped agent rules and [Architecture](ARCHITECTURE.md) to describe the implemented dependency direction.

## Acceptance and review

Run the applicable offline UI, catalog, resolver, and Android checks. Exercise browser playback and real Android playback, including background and screen-off transitions, lock-screen controls, queue edits, and reconnect. Confirm that supported older APKs still work with the Pages bundle, that console commands keep their existing public contracts, and that the browser entry does not gain eagerly loaded native resolver code. Compare first-play latency and bundle size against the baseline.

The first implementation decision is the shape of the transport contract. Start by extracting browser media I/O and adapting the existing native bridge. Use interfaces with concrete implementations for the behavior that varies, and preserve the existing queue helpers as functions. Review the resulting interface before moving catalog selection or adding import enforcement.
