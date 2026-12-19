# Playback coordination (`web/src/lib/modules/playback/`)

This module owns queue transformations, Android bridge command/state serialization, and per-row YouTube-to-JioSaavn failover tracking. [`playerStore.ts`](../../../stores/playerStore.ts) owns the React store state and consumes the [transport contract](transport.ts). [Playback composition](../../../playbackRuntime.ts) supplies the browser transport or the lazy Android bridge and passes in the queue selection policy.

There is no iOS app in this repository; native bridge behavior here targets Android (`NativePlayback` in [`web/src/plugins/`](../../../plugins/AGENTS.md) and [`android/`](../../../../../android/README.md)). See [iOS readiness](../../../../../../docs/IOS-READINESS.md) for future platform boundaries.

## Entry points and ownership

- [`browserTransport.ts`](browserTransport.ts) creates the media element, probes formats, loads sources, and translates media events into store callbacks.

- [`queue.ts`](queue.ts) — pure queue operations (`QueueItem`, `RepeatMode`), `createQueueItem`, `buildQueueSelection` (including web JioSaavn compilation deduping via `dedupeWebQueueItems`), shuffle/restore, append, insert-next, and remove.
- [`nativeQueue.ts`](nativeQueue.ts) — `buildNativeQueue`, `buildNativeTrackSource`, and `NATIVE_REPEAT`, mapping `QueueItem[]` to `NativeQueueItem[]` with required v2 `resolverKey` and optional `source`.
- [`nativeBridge.ts`](nativeBridge.ts) — `createNativePlaybackBridge`, owning serialized native mutations (`loadQueue`, `updateQueue`, `control`, `syncTransport`), `generation` tracking, `NativePlayback` state event / `visibilitychange` handling, and [`lookahead.ts`](../resolver/lookahead.ts) scheduling.
- [`failover.ts`](failover.ts) — `createRowFailoverTracker` and `resolveAndRecordYouTubeFallback`, managing per-`queueId` F1 Android failover to JioSaavn. Original `song.id`, saved favorites, and queue occurrence IDs retain their identity. The bridge confirms the alternate through an accepted snapshot with positive progress, then the fallback service records the [local link](../../../services/music/README.md#recording-links). A native error on a mapped alternate requests metadata revalidation before link removal.

## Browser and Android playback

- **Web (`HTMLAudioElement`):** Uses `queue.ts` and `playerStore.ts`. JioSaavn playback tries Vercel, then the Cloudflare Worker, then Render. Retry after a mid-track redirect failure starts at the next source.
- **Native v2 (`abiVersion >= 2`):** Sends `generation`, `queueId`, typed `resolverKey`, and optional pre-resolved `source` (`buildNativeQueue`). `PlaybackService` resolves unprimed rows on Media3's loader thread (`resolveJioSaavnAndOpen` for JioSaavn and `ResolverEngine` for headless YouTube), and `setResolvedSources` refreshes `PlaybackSourceRegistry` without disturbing the active `MediaItem`.
- **Foreground WebView resolution.** When headless YouTube resolution is unavailable, the WebView primes a source on the v2 row. Lookahead refreshes upcoming rows while the WebView runs.

The browser transport restores playback time after metadata loads during a quality switch. On Android, the bridge reloads the same queue occurrence with a new generation and seeks before resuming. Accepted native snapshots update the effective quality and Auto fallback status in the store. Both values describe playback for the current row.

## Canonical docs

- [Architecture](../../../../../../docs/ARCHITECTURE.md) — `playerStore`, queue lifecycle, v2 contracts, and F1/F3 fallback.
- [Android guide](../../../../../../docs/CAPACITOR.md) — `NativePlayback` v2 bridge and device verification.
- [Resolver code](../resolver/README.md) — YouTube stream resolution and lookahead pre-resolution.
- [Playback adapters AGENTS](../AGENTS.md), [App stores AGENTS](../../../stores/AGENTS.md), and [Bridge contracts AGENTS](../../../plugins/AGENTS.md).
