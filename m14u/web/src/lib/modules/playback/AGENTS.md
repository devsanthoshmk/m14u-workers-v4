# Playback coordination rules

- Serialize native bridge calls through `enqueueNativeMutation` in `nativeBridge.ts`, and preserve `generation` and `queueId` identity so stale snapshots, lookahead writes, or failover completions never overwrite newer selections or `clear()`.
- Record [verified alternate links](../../../services/music/README.md#recording-links) after the current fallback row reports positive progress. Scope F1 JioSaavn failover overrides (`activeFailoverMatches` / `resolveEffectiveTrackId` in `failover.ts`) to `queueId`; keep `song.id` and saved `favorites` unchanged.
- Send `generation` and typed `resolverKey` on v2 queue writes. Use optional `source` for foreground-resolved tracks and lookahead.
- Keep contracts aligned with [Bridge contracts](../../../plugins/AGENTS.md) and [App stores](../../../stores/AGENTS.md), and read [Architecture](../../../../../../docs/ARCHITECTURE.md) and [Android guide](../../../../../../docs/CAPACITOR.md) before changing queue or transport behavior. Verify both browser (`pnpm test:ui`) and Android device paths; there is no iOS app.
