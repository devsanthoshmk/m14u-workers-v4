# Shared components

- Render normalized props or store state. Keep provider requests, payload parsing, and URL construction outside components.
- Keep Home portals inside `HomeScrollContainer` so hidden Activity content stays off the current page. Keep pending scroll restoration intact during player keyboard shortcuts.
- `CatalogDialog.tsx` is lazy-loaded by `AppShell.tsx` only when `catalogStore.dialog` is open and serves both Web and Android for listening-language setup, Settings, and resolver diagnostics (`showIntro()` is gated by session dismissal in `catalogStore` and `useListeningPreferences.getState().setupComplete`); keep the JioSaavn/Open Audio catalog switcher (`catalogStore.choose`) disabled on Android. `QueuePanel.tsx` and `LyricsPanel.tsx` are also lazy-loaded only while the desktop right panel is open.
- `BrowserCompatibilityNotice.tsx` runs only on web (`!isNative()`) in `AppShell.tsx` when `getBrowserAudioCompatibility().supported` is `false`, warning users that search/browsing still work while audio playback requires the M14U app or a compatible browser; `PlaybackError.tsx` handles `BrowserUnsupportedPlaybackError` with an install link instead of `Retry`.
