# Android

- **Build and release:** Read [Android entry points](README.md) and [the Android guide](../../docs/CAPACITOR.md). Edit Capacitor or Gradle inputs and regenerate sync outputs. Use JDK 21 and keep the debug server override out of release APKs.
- **Bridge and playback:** Read [bridge contracts](../web/src/plugins/AGENTS.md) before changing plugin methods, events, or payloads. Keep Kotlin and TypeScript compatible with supported APK capabilities. Preserve authoritative native playback, queue identity, active buffers on queue edits, and source updates scoped to the current generation.
- **Sources and resolver:** Preserve origin and source validation, header allowlists, retry and cache bounds, and separation between YouTube and JioSaavn resolution. Read [live resolver setup](../../docs/LIVE-RESOLVER-SETUP.md) before changing bundle trust, delivery, or fallback.
- **WebView:** Preserve configured-origin isolation, the bridge-free offline fallback, and background playback across Back, offline/reconnect, and WebView reloads.
- **Window insets:** Keep system bars, display cutouts, and keyboard insets owned by the native WebView container. Check dialog and player bounds with the real Android bars visible.
- **Verification:** Run `./gradlew :app:test` from `m14u/android/` for native changes and `pnpm test:resolver:smoke` from `m14u/` for resolver changes. Verify affected playback, queue, background, and reconnect behavior on an Android device using the [device checklist](../../docs/CAPACITOR.md#build-and-verify).
