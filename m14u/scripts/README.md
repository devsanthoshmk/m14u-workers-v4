# Scripts

## Checks

- Automated Node tests are wired into the project [`package.json`](../package.json) (`pnpm test:*` commands run from `m14u/`):
  - `pnpm test:ui` runs the Vite SSR regression file directly with `node:test` to avoid test-runner worker deserialization failures seen on GitHub Actions. It covers [`ui-regressions.test.mjs`](ui-regressions.test.mjs), [`catalog-list.test.mjs`](catalog-list.test.mjs), [`resolver-core.test.mjs`](resolver-core.test.mjs), [`player-orchestration.test.mjs`](player-orchestration.test.mjs), and [`saavn-fallback.test.mjs`](saavn-fallback.test.mjs)
  - `pnpm test:music` — [`music-gateway.test.mjs`](music-gateway.test.mjs), [`music-cache.test.mjs`](music-cache.test.mjs), [`music-artists.test.mjs`](music-artists.test.mjs), [`music-storage.test.mjs`](music-storage.test.mjs), and [`music-playlist.test.mjs`](music-playlist.test.mjs) exercise the typed gateway, multi-page imports, occurrence edits, duplicate and cancellation rules, repository transactions, post-commit library notifications, bounded saved metadata hydration, provider error/cursor contracts, and discovery against controlled local HTTP responses.
    The music suite also checks Explore pagination and retry with [`explore-search.test.mjs`](explore-search.test.mjs).
  - `pnpm test:catalog` — [`catalog-worker.test.mjs`](catalog-worker.test.mjs), including fixture-backed YouTube search, playlist and artist-song paging, and official chart parsing through the pinned Innertube client
  - `pnpm test:resolver` — [`resolver-signing.test.mjs`](resolver-signing.test.mjs)
  - `pnpm test:resolver:smoke` — [`resolver-smoke.test.mjs`](resolver-smoke.test.mjs) (deterministic harness around [`resolver-smoke.mjs`](resolver-smoke.mjs); pass `--live` to `node scripts/resolver-smoke.mjs --live` for advisory live YouTube probing)
  - `pnpm test:deploy` — [`deploy-atomic.test.mjs`](deploy-atomic.test.mjs) (unit tests for the atomic CI/CD deploy and rollback scripts under `scripts/ci/`)
  - `pnpm test:backend` runs offline unified and legacy JioSaavn tests.
  - `pnpm test:live:smoke` runs the bounded release check against JioSaavn and its CDN through the local Vercel, Worker, and Render audio-only adapters. CI runs it before production deploys and on manual dry runs.
  - `pnpm test:live` — [`saavn-live.integration.mjs`](saavn-live.integration.mjs) (networked zero-mock live JioSaavn integration suite; kept separate from offline `pnpm test`)
- **Zero-mock live JioSaavn harness ([`saavn-live.integration.mjs`](saavn-live.integration.mjs)):**
  - Starts ephemeral local loopback HTTP listeners for the unified Render server ([`createWebServer`](../jiosaavn/web.mjs)), a Vercel single-dispatcher HTTP wrapper ([`api/dispatch.js`](../jiosaavn/api/dispatch.js) + `vercel.json` rewrite checks), and the Cloudflare Worker metadata failover handler ([`handleJioSaavnWorker`](../jiosaavn/core/cloudflare.mjs)), hitting real `https://www.jiosaavn.com/api.php` and `https://aac.saavncdn.com` with zero mocks (no UI dev server or deploy tokens needed).
  - Uses a Vite SSR module loader (`createServer`) to execute [`jiosaavn.ts`](../web/src/services/jiosaavn/jiosaavn.ts), [`saavnDiscovery.ts`](../web/src/services/jiosaavn/saavnDiscovery.ts), and [`homeDiscovery.ts`](../web/src/services/homeDiscovery.ts) directly against the loopback origins (including Vercel → Worker TCP metadata failover). It also loads [app music composition](../web/src/services/music/appCollections.ts) to check typed Home browse, playlist details, and bounded playlist cover hydration against the same origins.
  - Reuses [`ci/verify-live.mjs`](ci/verify-live.mjs) (`verifyJioSaavnLive` / `probeOriginProfile`) and [`../jiosaavn/scripts/diagnose-saavn.mjs`](../jiosaavn/scripts/diagnose-saavn.mjs) (`--live`) to assert discovery categories, CDN `206` strong `ETag` ranges, regional/`urdu` language controls, `channel.getDetails` enrichment, and catalog routes.
  - Separates `[LIVE_EVIDENCE_UNAVAILABLE]` (blocked network vantage, Akamai `403`, or `429` rate limits) from genuine contract failures, and guarantees deterministic cleanup of the Vite SSR instance and both loopback HTTP servers so the Node test runner exits cleanly.
- Deployment, APK, and youtubei.js dependency-update workflows run `pnpm test:music` in offline validation.
- The UI regression suite uses controlled responses to check Home browse across both web catalogs and both Android catalog routes. It checks successful, empty, unsupported, and unavailable lanes. The Android fixture simulates the native route policy and checks that YouTube Moods and Genres contain playlists, albums, and songs returned by typed search. See the [Android guide](../../docs/CAPACITOR.md#build-and-verify) for the WebView check.
- The local `pnpm test` command includes [Home browser checks](home-browser.test.mjs) in Chromium. Offline fixtures cover catalog unavailability, sparse and full Quick picks, multilingual title wrapping and overflow at phone and desktop widths in both themes, provider artwork, paged imports and persistence in the selected playlist, saved-library navigation, and keyboard sidebar resizing. Import checks also exercise row-based create-and-import, failure, and cancellation. Run `pnpm test:browser` for browser-only verification before merging Home changes. Set up Chromium from `m14u/`:

  ```sh
  npm --prefix jiosaavn/scripts ci --ignore-scripts
  npm --prefix jiosaavn/scripts exec -- playwright install chromium
  pnpm test:browser
  ```

- [Manual console smoke check](manual/console-api-smoke.js) runs in `dev-browser`, not Node or CI. With the app already running at `http://localhost:5173`, run `dev-browser --browser m14u-test < scripts/manual/console-api-smoke.js` from `m14u/`.
- [`local-dev-routing.test.mjs`](local-dev-routing.test.mjs) uses the Vite dev config and loopback HTTP to verify local profile capabilities, Home discovery failover, and audio redirect and byte-range behavior with offline upstream fixtures. It runs in `pnpm test:ui`.

## Live YouTube release probe

Run from `m14u/` with project dependencies installed. Select the operations affected by the release. Candidate mode runs the production gateway and the in-process Vite SSR Worker with real anonymous YouTube requests. Hosted mode uses the same gateway against the deployed Worker over HTTPS. Both verify the Worker revision. Candidate records identify a dirty checkout as a working-tree rehearsal. Use a clean release checkout for release approval.

```sh
pnpm test:live:youtube --candidate --revision "$(git rev-parse HEAD)" \
  --op search-playlist --op page-playlist --op playlist --op playlist-page --op chart
pnpm test:live:youtube --origin https://m14u-api.sanpro.workers.dev \
  --revision "$RELEASE_SHA" --op page-playlist --op playlist-page --op chart
```

| Changed operation | Selectors |
| --- | --- |
| Filtered search | `search-song`, `search-artist`, `search-album`, `search-playlist` |
| Search continuation | `page-song`, `page-artist`, `page-album`, `page-playlist` |
| Playlist discovery and traversal | `playlist` opens a search result, `playlist-page` samples a real continuation, and `playlist-full` verifies exhaustion within 20 pages for import changes |
| Global chart and artist tracks | `chart` opens a Global chart playlist, and `artist-page` follows an all-songs continuation |
| Detail and Android search/recommendation paths | `album`, `song`, `suggest`, `legacy-search`, `up-next` |

Playlist paging accepts up to two repeatable `--playlist-id` public controls. Choose public playlists known to return multiple pages if the default playlist controls no longer page. The probe uses en/US and can try one backup control on sparse results. It bounds each request via the gateway and runs selected operations within two minutes. A visible challenge or rate limit stops further requests. Exit `0` means all selected checks passed, `1` means a contract or setup failure, and `2` means evidence is unavailable. A Worker 5xx can hide the upstream cause, so triage it against another clean vantage or known-good revision before classifying it. Retain the redacted JSON records with the release review. They include the revision, mode, locale, status when available, outcome, and returned row counts.

For release decisions and UI/device evidence, follow [gateway verification](../../docs/MUSIC-GATEWAY.md#verification-and-adoption). Keep this command outside `pnpm test`, PR gates, and the JioSaavn live suites.

## Build, resolver, and release
- [`build-resolver.mjs`](build-resolver.mjs) builds both the legacy v1 worker ([`resolver-worker.ts`](resolver-worker.ts)) and the v2 headless QuickJS bundle ([`resolver-headless.ts`](resolver-headless.ts) + [`resolver-headless-runtime.ts`](resolver-headless-runtime.ts), with `--v2`). [`stage-resolver-assets.mjs`](stage-resolver-assets.mjs) copies the published signed v2 files into `dist-worker-assets/` for the Worker's static assets. See [Live resolver setup](../../docs/LIVE-RESOLVER-SETUP.md).
- [`ci/`](ci/verify-live.mjs) provides the unified deployment and rollback runners invoked by [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml) in the order `validate` → Vercel → Cloudflare → Render (`deploy-render` needs both earlier deploy jobs):
  - [`detect-targets.mjs`](ci/detect-targets.mjs): NUL-safe diff target detector enforcing the `JIOSAAVN_MIGRATION_MODE` rollout gate (`prepare`, `render-cutover`, `vercel-cutover`, `unified`), `verify_profile` (`legacy`, `unified-baseline`, `discovery`), and pre-mutation `refs/heads/main` freshness checks (`--check-main-freshness`); `m14u/jiosaavn/core/` changes also trigger `cloudflare` alongside `vercel`/`render` because `worker.ts` imports `jiosaavn/core/cloudflare.mjs`.
  - [`cloudflare-atomic.mjs`](ci/cloudflare-atomic.mjs): ACID Pages + Worker deploy and rollback. It uses the immutable Pages artifact ID emitted by validation, rechecks main after the Worker upload, and promotes only the version ID from that upload. It reads the built `dist/index.html` main bundle path, defines `M14U_WORKER_COMMIT_SHA` on `wrangler versions upload`, and invokes `verifyCloudflareLive` with `requireJioSaavnFallback: true`, `expectedPagesBundlePath`, and `expectedWorkerCommit`.
  - [`vercel-atomic.mjs`](ci/vercel-atomic.mjs): Uses `/v4/aliases/{hostname}` and `/v13/deployments/{id}`, stages `--prod --skip-domain --yes`, verifies the staged candidate (with optional `VERCEL_PROTECTION_BYPASS`), promotes via `vercel promote`, and rolls back via `vercel rollback` if live verification fails. Candidate-live and rollback-previous verification waits for cache-busted `/api/version` `commit` to equal `GITHUB_SHA`.
  - [`render-atomic.mjs`](ci/render-atomic.mjs): Checks for unrelated active deploys, triggers explicit `commitId` deploys, checks effective service settings and the direct `NODE_VERSION` pin before triggering or adopting a settings deploy, handles cancel/lost-response reconciliation, and restores via `POST /v1/services/{id}/rollback` (polling the new rollback deploy ID and verifying the previous profile). Non-legacy candidate-live verification passes `requireRenderAudioOnly`.
  - [`verify-live.mjs`](ci/verify-live.mjs): Live verifier for Cloudflare (`verifyCloudflareLive`) and JioSaavn (`verifyJioSaavnLive` + `probeOriginProfile`) supporting `legacy`, `unified-baseline`, `discovery`, and Render `M14U_RENDER_AUDIO_ONLY` (`!capabilities.includes('search')`, asserting `404` on metadata routes while verifying `/api/audio/:id` byte ranges). With `requireJioSaavnFallback`, it waits for the served Pages HTML to name `expectedPagesBundlePath` (12 cache-busted attempts, 3s apart), fetches that bundle and checks it targets the Worker origin and omits retired routes, then requires `/api/jiosaavn/version` `mode: 'redirect'`, `contractVersion: 1`, `expectedWorkerCommit`, and `search`/`trending`/`browse`/`lyrics`/`catalog-search`/`audio`/`suggestions` (8 cache-busted attempts), plus non-empty `/api/jiosaavn/search/songs` and `/api/jiosaavn/songs/:id/lyrics` responses and a `HEAD /api/jiosaavn/audio/:id` redirect to the approved CDN. Discovery verification samples Hindi, Tamil, and anonymous feeds three times with cache bypass and checks item-language provenance in those controls and a multilingual sample. It reports category playback evidence from the Render relay or the Vercel redirect and runner CDN probes. The live Cloudflare recommendation check validates the response shape and accepts an empty track array. `pnpm test:catalog` verifies recommendation generation with controlled provider data.
- Unified JioSaavn diagnostics and browser capture live under [`../jiosaavn/scripts/`](../jiosaavn/scripts/diagnose-saavn.mjs): [`diagnose-saavn.mjs`](../jiosaavn/scripts/diagnose-saavn.mjs) (`--local` offline harness, `--live --origin <url>`, or bounded live cross-origin probes) and [`inspect-jiosaavn.mjs`](../jiosaavn/scripts/inspect-jiosaavn.mjs) (isolated optional Playwright capture helper; see [`../jiosaavn/AGENTS.md`](../jiosaavn/AGENTS.md)).
- [`android-update.sh`](android-update.sh) (`pnpm android:update`) builds, installs, and launches the debug APK on an attached USB device (supporting `--local [PORT]` for Vite loopback debugging). [`sign-android-release.sh`](sign-android-release.sh) handles APK signing when running the release steps locally. See the [Android guide](../../docs/CAPACITOR.md) and [release workflow](../../.github/workflows/build-apk.yml).

Read [AGENTS.md](AGENTS.md) before changing build or test scripts.
