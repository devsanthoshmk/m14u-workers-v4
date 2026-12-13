# Playback coordination (`web/src/lib/modules/playback/`)

This module owns queue transformations, Android bridge command/state serialization, and per-row YouTube-to-JioSaavn failover tracking. [`playerStore.ts`](../../../stores/playerStore.ts) owns the React store state and browser `HTMLAudioElement` playback, and wires this folder for queue edits and native Android coordination.

There is no iOS app in this repository; native bridge behavior here targets Android (`NativePlayback` in [`web/src/plugins/`](../../../plugins/AGENTS.md) and [`android/`](../../../../../android/README.md)). See [iOS readiness](../../../../../../docs/IOS-READINESS.md) for future platform boundaries.

## Entry points and ownership

- [`queue.ts`](queue.ts) — pure queue operations (`QueueItem`, `RepeatMode`), `createQueueItem`, `buildQueueSelection` (including web JioSaavn compilation deduping via `dedupeWebQueueItems`), shuffle/restore, append, insert-next, and remove.
- [`nativeQueue.ts`](nativeQueue.ts) — `buildNativeQueue`, `buildNativeTrackSource`, and `NATIVE_REPEAT`, mapping `QueueItem[]` to `NativeQueueItem[]` with v2 `resolverKey` + optional `source` (when `abiVersion >= 2`) or legacy `url` fields.
- [`nativeBridge.ts`](nativeBridge.ts) — `createNativePlaybackBridge`, owning serialized native mutations (`loadQueue`, `updateQueue`, `control`, `syncTransport`), `generation` tracking, `NativePlayback` state event / `visibilitychange` handling, and [`lookahead.ts`](../resolver/lookahead.ts) scheduling.
- [`failover.ts`](failover.ts) — `createRowFailoverTracker` and `resolveAndRecordYouTubeFallback`, managing per-`queueId` F1 Android failover to JioSaavn. Original `song.id`, saved favorites, and queue occurrence IDs retain their identity. The bridge confirms the alternate through an accepted snapshot with positive progress, then the fallback service records the [local link](../../../services/music/README.md#recording-links). A native error on a mapped alternate requests metadata revalidation before link removal.

## Legacy vs. native playback

- **Web (`HTMLAudioElement`):** Uses `queue.ts` and `playerStore.ts`. JioSaavn playback tries Vercel, then the Cloudflare Worker, then Render. Retry after a mid-track redirect failure starts at the next source.
- **Native v2 (`abiVersion >= 2`):** Sends `generation`, `queueId`, typed `resolverKey`, and optional pre-resolved `source` (`buildNativeQueue`). `PlaybackService` resolves unprimed rows on Media3's loader thread (`resolveJioSaavnAndOpen` when `saavnUnprimed` is `true`, `ResolverEngine` for YouTube), and `setResolvedSources` refreshes `PlaybackSourceRegistry` without disturbing the active `MediaItem`.
- **Legacy v1 compatibility (`abiVersion < 2` or `saavnUnprimed: false`):** Populates `url` on the active row (from `options.active.legacyUrl` in `buildNativeQueue`) and relies on foreground stream resolution ([`getStreamData.ts`](../getStreamData.ts)) and lookahead priming for `jiosaavn:` tracks.

## Canonical docs

- [Architecture](../../../../../../docs/ARCHITECTURE.md) — `playerStore`, queue lifecycle, v2 contracts, and F1/F3 fallback.
- [Android guide](../../../../../../docs/CAPACITOR.md) — `NativePlayback` v2 bridge and device verification.
- [Resolver code](../resolver/README.md) — YouTube stream resolution and lookahead pre-resolution.
- [Playback adapters AGENTS](../AGENTS.md), [App stores AGENTS](../../../stores/AGENTS.md), and [Bridge contracts AGENTS](../../../plugins/AGENTS.md).
