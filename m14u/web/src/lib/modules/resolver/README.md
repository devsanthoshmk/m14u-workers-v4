# Stream resolver (`web/src/lib/modules/resolver/`)

This module owns environment-agnostic YouTube stream extraction, isolated QuickJS player-script evaluation, foreground Android transport, and bounded lookahead pre-resolution. See [`lib/modules/AGENTS.md`](../AGENTS.md) for resolver invariants and [`playback/`](../playback/README.md) for queue/bridge coordination.

## Entry points and ownership

- [`core.ts`](core.ts) — `resolveYouTubeStreams` and `configureYouTubeEvaluator`. Runs `youtubei.js/web` with a `VISIONOS` Innertube fast path (30-minute per-`fetch` `visitorData` cache) and lazy `Player` fallback (`TV`, `TV_EMBEDDED`, `MWEB`), suppressing `youtubei.js` logs (`Log.Level.NONE`) and rejecting non-HTTPS, non-`.googlevideo.com`, `sabr=1`, and `enhanced_except_` URLs.
- [`playerEvaluator.ts`](playerEvaluator.ts) — `createPlayerEvaluator`, running upstream player signature/n-transform scripts inside an isolated QuickJS WASM VM (`16 MiB` memory, `512 KiB` stack, `150 ms` deadline) with no host or bridge APIs exposed.
- [`foregroundConfig.ts`](foregroundConfig.ts) reads the foreground resolver build flags for both playback and Settings diagnostics.
- [`capacitorTransport.ts`](capacitorTransport.ts) — `createCapacitorFetch`, `capacitorFetch`, and `evaluatePlayerScript` for the foreground Android path. Routes explicit `CapacitorHttp.request` calls (without patching global `fetch` or XHR) under strict YouTube HTTPS host, safe-header, payload-size, concurrency (`4`), and same-origin redirect (`max 3`) limits.
- [`lookahead.ts`](lookahead.ts) — `createLookaheadManager`, `buildResolverKey`, and `computeSourceExpiryMs`. Pre-resolves up to 2 upcoming rows (`repeatMode`-aware, `45 s` freshness margin) and pushes `setResolvedSources` updates scoped to active `generation`.
- [`abortSignal.ts`](abortSignal.ts) — `anyAbortSignal` and `timeoutAbortSignal` helpers with cleanup for older WebView runtimes.

## Headless and foreground resolution

- **Native headless v2 (capable Android APKs):** [`scripts/resolver-headless.ts`](../../../../../scripts/resolver-headless.ts) compiles `core.ts` and `playerEvaluator.ts` into the signed `androidx-js-1` bundle executed inside `JavaScriptSandbox` by [`ResolverEngine.kt`](../../../../../android/app/src/main/java/dev/m14u/app/ResolverEngine.kt). When `nativeYouTube` is advertised, [`resolveTrack.ts`](../resolveTrack.ts) returns `{ kind: 'native' }` and WebView `lookahead.ts` skips YouTube rows (`shouldResolve`).
- **Foreground Android resolution.** Devices without `nativeYouTube` run the lazy [Android foreground adapter](androidForeground.ts) through [`getStreamData.ts`](../getStreamData.ts). The adapter races `capacitorTransport.ts` and `core.ts` against the optional signed Web Worker in [`liveResolver.ts`](../liveResolver.ts). Keep `VITE_YOUTUBE_JS_RESOLVER` enabled by default for devices without headless support. Setting it to `false` requires a configured signed v1 worker for foreground playback. Media3 can play sources the WebView has primed. See [older Android support](../../../../../../docs/CAPACITOR.md#newpipe-removal-and-older-android) for background limits.
- **Web browsers:** Do not resolve YouTube playback; web uses JioSaavn or Open Audio through [`getStreamData.ts`](../getStreamData.ts). There is no iOS app in this repo ([iOS readiness](../../../../../../docs/IOS-READINESS.md)).

## Canonical docs

- [Architecture](../../../../../../docs/ARCHITECTURE.md) — playback paths, v2 bridge contracts, and lookahead rules.
- [Live resolver setup](../../../../../../docs/LIVE-RESOLVER-SETUP.md) — v2 bundle signing, v1 legacy worker, and `pnpm test:resolver:smoke`.
- [Android guide](../../../../../../docs/CAPACITOR.md) and [`android/`](../../../../../android/README.md) — native `ResolverEngine` and `PlaybackService`.
