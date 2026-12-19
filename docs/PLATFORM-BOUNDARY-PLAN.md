# Platform boundary migration

## Implemented boundaries

1. The baseline at `315f09b` passed 15 orchestration cases. [Player orchestration tests](../m14u/scripts/player-orchestration.test.mjs) now cover browser compilation deduplication, Android duplicate occurrences, active queue edits on both transports, and late results after Clear or reselection. The native mock exercises current v2, v2 without capability negotiation, and conservative v2 behavior when a bridge reports ABI 1. APKs with the retired v1 queue contract require an update. [Older Android support](CAPACITOR.md#newpipe-removal-and-older-android).
2. [App startup](../m14u/web/src/main.tsx) installs the typed [playback transport](../m14u/web/src/lib/modules/playback/transport.ts). The [browser adapter](../m14u/web/src/lib/modules/playback/browserTransport.ts) owns the media element, codec checks, source loading, and event translation. Android loads the [native bridge](../m14u/web/src/lib/modules/playback/nativeBridge.ts) on demand. Media3 owns playback, native auto-advance, and system controls.
3. The [player store](../m14u/web/src/stores/playerStore.ts) manages shared actions, queue identity, cancellation, persisted state, and normalized snapshots. The composition supplies the queue deduplication policy and transport. [Row failover](../m14u/web/src/lib/modules/playback/failover.ts) keeps F1 matches scoped to queue occurrences. The [fallback store](../m14u/web/src/services/jiosaavn/saavnFallback.ts) applies F3 session policy using runtime dependencies for connectivity, visibility, storage, and probing.
4. The [catalog runtime](../m14u/web/src/services/catalog/catalogRuntime.ts) supplies browser preferences or the Android YouTube default with its F3 override to the [catalog route selector](../m14u/web/src/services/catalog/catalogRoute.ts). It serves both the app and standalone gateway consumers through [the existing entry point](../m14u/web/src/services/catalog/policy.ts). Stream resolution takes a separate runtime configuration. The [Android foreground resolver](../m14u/web/src/lib/modules/resolver/androidForeground.ts) loads its resolver, Capacitor HTTP adapter, and optional signed worker on demand.
5. The orchestration suite checks source dependencies in the player and fallback stores, transport contracts, queue and failover helpers, stream and track resolution, and catalog route selector. Runtime adapters supply platform detection, native calls, and browser media I/O to these modules. [Architecture](ARCHITECTURE.md#from-track-selection-to-playback).

## Browser entry bundle

Both builds used `pnpm build` with the lockfile dependencies and default build settings. Sizes are Vite's report for the JavaScript entry.

| Build | Minified | Gzip |
| --- | ---: | ---: |
| Baseline at `315f09b` | 554.28 kB | 175.71 kB |
| After migration | 546.08 kB | 173.39 kB |

## First playback

Headless Chromium 159 played a local AAC fixture through the normal `m14u.play(track)` action. The median time from selection to the browser's `playing` event was 76.9 ms at baseline and 78.3 ms after migration. Each build used nine fresh browser contexts after one warm-up run. This measures local media startup with controlled responses.

## Device verification

Offline tests exercise browser media events and the Android bridge with fixtures. Android first-play latency and the installed APK matrix remain unmeasured. Before publishing Pages, exercise audible playback, screen-off and background transitions, lock-screen controls, queue edits, and reconnect on current and foreground-only v2 APKs. Record the APK versions and compare time from selection to audible playback with the baseline using the same device and track. [Android device checks](CAPACITOR.md#build-and-verify).
