# Playback coordination rules

- Serialize native bridge calls through `enqueueNativeMutation` in `nativeBridge.ts`, and preserve `generation` and `queueId` identity so stale snapshots, lookahead writes, or failover completions never overwrite newer selections or `clear()`.
- Record [verified alternate links](../../../services/music/README.md#recording-links) after the current fallback row reports positive progress. Scope F1 JioSaavn failover overrides (`activeFailoverMatches` / `resolveEffectiveTrackId` in `failover.ts`) to `queueId`; keep `song.id` and saved `favorites` unchanged.
- Preserve legacy `abiVersion < 2` (`legacyUrl`) and `saavnUnprimed === false` priming compatibility alongside v2 `resolverKey`/`source` payloads in `nativeQueue.ts` and `nativeBridge.ts`.
- Keep contracts aligned with [Bridge contracts](../../../plugins/AGENTS.md) and [App stores](../../../stores/AGENTS.md), and read [Architecture](../../../../../../docs/ARCHITECTURE.md) and [Android guide](../../../../../../docs/CAPACITOR.md) before changing queue or transport behavior. Verify both browser (`pnpm test:ui`) and Android device paths; there is no iOS app.
