# Capacitor bridge contracts

- Keep plugin registration names, method/event names, and payloads paired with `android/app/src/main/java/dev/m14u/app/`. A TypeScript interface does not validate native payloads at runtime.
- `NativePlayback` v2 (`NativePlayback.ts` / `NativePlaybackPlugin.kt`):
  - `getCapabilities()` reports APK `versionCode` and `versionName` alongside resolver capabilities. `platform.ts` caches the parsed capabilities and uses v2 defaults when detection fails. Pages treats a missing build number as an update signal.
  - Exposes `getCapabilities()`, `loadQueue()`, `updateQueue()`, `setResolvedSources()`, `control()`, `getState()`, `probeYouTube()`, and `addListener('state', ...)`. `loadQueue`, `updateQueue`, `setResolvedSources`, and `NativePlaybackState` carry `generation` so stale snapshots and out-of-order lookahead writes are rejected/ignored.
  - `queueId` identifies each queue row (supporting duplicate track IDs across distinct `queueId`s), timing is in seconds, and `-1` means sleep at end of track.
  - Require `resolverKey` for each `NativeQueueItem` and a `generation` for each queue write. `source` is optional. JioSaavn rows can resolve without a primed source. Keep `setResolvedSources` scoped to the current generation and preserve the active MediaItem.
- `AppUpdater` (`AppUpdater.ts` / `AppUpdater.kt`): Preserve `checkForUpdate` and `openDownloadUrl` payload contracts for GitHub Release APK checks and downloads.
