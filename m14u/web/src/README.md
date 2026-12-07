# M14U application source (`web/src/`)

`web/src/` contains the shared React client used by Cloudflare Pages and Android's Capacitor WebView, plus the Cloudflare catalog Worker in [`backend/`](backend/README.md) (deployed separately from the static UI build).

There is no iOS app in this repository; see [iOS readiness](../../../docs/IOS-READINESS.md) for future platform boundaries and [the system guide](../../../docs/README.md) for the repository-wide map.

## Entry points and ownership

- **Listen Along:** The Now Playing track menu shows a disabled “Listen Along” button labeled “Coming soon” on mobile and desktop.
- **App boot and routing:** [`main.tsx`](main.tsx) initializes `playerStore` and the `window.m14u` console harness before mounting [`App.tsx`](App.tsx), which wraps the layout in [`AppShell`](components/layout/AppShell.tsx), renders [`HomeScrollContainer`](components/layout/RouteScroll.tsx) inside React `<Activity>` for Home (`/`) once visited, lazy-loads and unmounts `/search`, `/favorites`, `/now-playing` (with [`NowPlayingSkeleton.tsx`](pages/NowPlayingSkeleton.tsx)), `/queue`, and `*` via `<Routes>` inside [`RouteErrorBoundary`](components/layout/RouteErrorBoundary.tsx) and [`RouteScrollContainer`](components/layout/RouteScroll.tsx), and checks for legacy v1 live-resolver updates on native builds.
- **Home reveal:** Home reuses its shelf markup when only reveal bookkeeping changes. Scroll restoration waits for the active discovery lanes, and shelf cards prefer compact, lazily decoded covers. Android creates deferred cover images near the viewport to avoid retaining route DOM through pending WebView image loads.
- **Pages and UI:** [`pages/`](pages/AGENTS.md) owns all routed views (`HomePage.tsx`, `SearchPage.tsx`, `FavoritesPage.tsx`, `NowPlayingPage.tsx`, `QueuePage.tsx`, `NotFoundPage.tsx`); [`components/`](components/AGENTS.md) owns `AppShell`, navigation/settings dialogs, route scroll/error wrappers, player controls, queue/lyrics panels, and shared UI; [`hooks/`](hooks/AGENTS.md) owns keyboard shortcuts, browser Media Session gating, sleep timer, and slow-loading indicator.
- **State stores:** [`stores/`](stores/AGENTS.md) owns [`playerStore.ts`](stores/playerStore.ts) (browser audio, persisted state, and native bridge wiring), [`catalogStore.ts`](stores/catalogStore.ts), [`uiStore.ts`](stores/uiStore.ts), and [`listeningPreferences.ts`](stores/listeningPreferences.ts). [`lib/stores/`](lib/stores/AGENTS.md) owns [`search.ts`](lib/stores/search.ts) (`useSearchStore`) and [`list.ts`](lib/stores/list.ts) (`useListStore`), while `useSaavnFallbackStore` lives in [`services/jiosaavn/saavnFallback.ts`](services/jiosaavn/saavnFallback.ts).
- **Catalog and provider services:** [`services/catalog/`](services/catalog/README.md) owns Worker requests, catalog selection, and search ranking. [`services/jiosaavn/`](services/jiosaavn/README.md) owns the JioSaavn app adapter, discovery, queue refills, and Android fallback. [`catalogPlayback.ts`](services/catalogPlayback.ts), [`homeDiscovery.ts`](services/homeDiscovery.ts), and [`lyrics.ts`](services/lyrics.ts) handle catalog-aware playback actions, home shelves/diagnostics, and LRCLIB lyrics.
- **Playback and stream resolution:** [`lib/modules/`](lib/modules/AGENTS.md) owns [`resolveTrack.ts`](lib/modules/resolveTrack.ts), [`getStreamData.ts`](lib/modules/getStreamData.ts), and legacy v1 [`liveResolver.ts`](lib/modules/liveResolver.ts). Queue edits, failover tracking, and the Android bridge live in [`lib/modules/playback/`](lib/modules/playback/README.md); YouTube stream resolution and lookahead live in [`lib/modules/resolver/`](lib/modules/resolver/README.md).
- **Native bridge and platform utilities:** [`plugins/`](plugins/AGENTS.md) defines the Capacitor TypeScript interfaces (`NativePlayback`, `StreamExtractor`, `AppUpdater`) paired with [`android/`](../../android/README.md). [`lib/utils.ts`](lib/utils.ts) (`cn`) and [`lib/utils/`](lib/utils/) hold class helpers, capability caching ([`platform.ts`](lib/utils/platform.ts)), browser audio codec probing ([`browserAudioSupport.ts`](lib/utils/browserAudioSupport.ts)), runtime config, language ranking, and track identity helpers.
- **Catalog Worker:** [`backend/`](backend/README.md) owns the Cloudflare Worker (`worker.ts`) and Vite dev adapter (`localAdapter.ts`) serving `/api/*` metadata routes and `/api/stream` open-track lookup (see [`backend/AGENTS.md`](backend/AGENTS.md)).
- **Testing, types, styles, and shared helpers:** [`lib/testing/`](lib/testing/AGENTS.md) implements `window.m14u`; [`index.css`](index.css) defines global styles; [`types/`](types/) and [`utils/`](utils/) hold shared types and formatting/storage/artwork helpers.

## Browser vs. Android paths

- **Web browsers:** Default to JioSaavn and switchable to Open Audio in Settings; playback uses `HTMLAudioElement` via `playerStore.ts`. Web builds do not resolve YouTube playback.
- **Android (native v2 vs. legacy):** Android bypasses the web catalog switch and sends `catalog=youtube` by default (switching to guarded JioSaavn fallback only during F1/F3 outages). Capable APKs (`nativeYouTube` / `NativePlayback` v2) pass unresolved track references to `PlaybackService` in `android/` for foreground and background Media3 playback; older APKs fall back to foreground JS extraction (`getStreamData.ts` + `capacitorTransport.ts` + optional v1 `liveResolver.ts`) and `StreamExtractor` (`NewPipe`).

## Canonical docs

- [Architecture](../../../docs/ARCHITECTURE.md) — state ownership, catalog metadata, and end-to-end playback flow.
- [Android guide](../../../docs/CAPACITOR.md) — Capacitor setup, native plugins, offline fallback, and device checks.
- [Live resolver setup](../../../docs/LIVE-RESOLVER-SETUP.md) — v2 headless and legacy v1 signed resolver bundles.
- [Console API](../../../docs/CONSOLE-API.md) — browser and WebView inspection via `window.m14u`.
- [Setup](../../../docs/SETUP.md) — environment variables, local dev routing, and hosting.
