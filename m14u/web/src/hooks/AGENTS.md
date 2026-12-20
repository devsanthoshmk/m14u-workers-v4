# Browser controls

- Register Android dialogs and player overlays with `useDismissOnBack` so the existing WebView history callback dismisses them in stack order. Push entries on open and keep the underlying entry in place when Back dismisses the top overlay. See [Android Back](../../../../docs/CAPACITOR.md#android-back).
- Keep native keyboard activation on focused controls; the window-level player shortcuts (`useKeyboardShortcuts.ts`) are a fallback for unhandled events.
- Android uses the Media3 session for OS transport controls. Keep browser Media Session registration (`useMediaSession.ts`) gated off on Android to avoid competing handlers.
- Keep timer/loading utilities (`useSleepTimer.ts`, `useSlowLoading.ts`) decoupled from provider payloads and cleaned up on unmount.

- Read [Home adoption](../services/music/README.md#home-adoption) when changing `useHomeCollections`. Preserve settled lanes on warm reveal, cancel stale requests, and keep auxiliary lane readiness independent of scroll restoration.

- `useSavedLibrary` reads local membership and playlists on activation and the shared library revision. Hydrate only the visible saved batch through `appSavedLibrary.hydrate`, cancel stale work on hide/catalog changes, and keep stored references visible when details fail. `useHomeCollections({ loadSections: false })` supports shell collection details and local playlist edits without loading discovery lanes. Preserve a selection opened by the shell during hook initialization.
