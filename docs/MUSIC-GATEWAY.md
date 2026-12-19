# Music gateway

The music gateway supplies typed entity data and user playlists to the app. [App composition](../m14u/web/src/services/music/appCollections.ts) uses the existing provider URLs, catalog policy, Home discovery, and IndexedDB adapter. Home and the boot-registered [console](CONSOLE-API.md#music-collections) share this composition. Headless list loads serve console commands and tests. The Home hook adds typed collection lanes alongside existing song discovery.

## Boundaries

- The public client entry point is [`services/music/index.ts`](../m14u/web/src/services/music/index.ts); see its [usage and contracts](../m14u/web/src/services/music/README.md).
- Platform-independent domain and orchestration code receives policy, HTTP, storage and playback behavior as dependencies. Browser storage belongs to a concrete adapter. Android's native service remains authoritative for background playback.
- Typed metadata uses JioSaavn or Open Audio on the website, YouTube on Android, and the same JioSaavn gateway instance during active Android F3 fallback. Open Audio supports typed song discovery and related recordings through the existing catalog Worker. Provider operations without a viable Open Audio implementation report `unsupported`.
- Provider-qualified references identify songs, albums, playlists and artists. An origin retry retains the same identity. A song on a different provider is a separate identity, never an implicit replacement for a saved song.
- Local library data and generated mixes require no account or synchronization backend. Initializing a new repository does not automatically import or modify existing player-store data.
- External metadata enrichment (Spotify, Last.fm, MusicBrainz and Wikimedia), cloud accounts, hosted sharing, and downloads are outside this implementation. See the [adoption plan](MUSIC-GATEWAY-PLAN.md) for remaining client paths.

## Client ownership

| Path | Current owner |
| --- | --- |
| Home collections | [Home hook](../m14u/web/src/hooks/useHomeCollections.ts) and [collection service](../m14u/web/src/services/music/homeCollections.ts) use app composition for typed lanes, covers, details, pagination, imports and local edits. Home uses gated JioSaavn browse groups and official YouTube chart playlists. When JioSaavn browse is partial, Home keeps populated lanes and searches for missing charts. Missing mood or genre groups use bounded category search across playlists, albums, and songs. |
| Desktop sidebar and collection console | [Saved library hook](../m14u/web/src/hooks/useSavedLibrary.ts), [app shell](../m14u/web/src/components/layout/AppShell.tsx), and [console](../m14u/web/src/lib/testing/console-api.ts) share the app composition and local repository. |
| Home song shelves | [Home page](../m14u/web/src/pages/HomePage.tsx) disables the hook’s optional typed song lane and calls `appMusic.home` for song shelves. Those operations reuse [Home song shelves](../m14u/web/src/services/music/homeSongShelves.ts), including typed Android recommendations and chart-track supplementation for Quick picks. |
| Explore and legacy lists | [Search store](../m14u/web/src/lib/stores/search.ts) and [list store](../m14u/web/src/lib/stores/list.ts) call `appMusic`. Explore calls typed gateway search and suggestions, including the YouTube blended search adapter. The list compatibility adapter resolves typed details and playlist cursors. The stores retain enrichment, cancellation, and console contracts. Home details use the collection service directly. |
| Lyrics | The lyrics panel calls `appMusic.lyrics`, which uses [LRCLIB lookup](../m14u/web/src/services/lyrics.ts) with recording checks, then the typed JioSaavn adapter for eligible plain lyrics. |
| Playback, favorites, and history | [Player store](../m14u/web/src/stores/playerStore.ts) owns playback coordination, favorite and history state, and the queue handoff. [Platform ownership](PLATFORM-BOUNDARY-PLAN.md#implemented-boundaries) documents the stream resolver, native bridge, and Android service. |

## Provider capabilities

The catalog Worker’s additive YouTube routes expose single-song lookup, chart playlist discovery, and paged search, playlist, and artist-song results. See the [backend route reference](../m14u/web/src/backend/README.md). Cursors are operation-bound opaque values; callers must retain the original query/entity/filter/locale and must not move cursors between providers.

JioSaavn retains its existing independent metadata origins and paged routes. Playlist responses preserve the provider-reported count independently from returned rows; see the [service route contracts](../m14u/jiosaavn/README.md). Unknown totals remain unknown, and provider counts do not establish the number of playable songs.

Mood discovery uses matching browse groups when available and searches with language and mood terms. Search terms provide candidate tracks. Track-level labels require supporting metadata. Song and playlist discovery expose explicit result states and continue active branches through an intent cursor. The [application discovery contract](../m14u/web/src/services/music/README.md#application-discovery) defines continuation and recommendation fallback. Local membership and history filters operate over supplied/loaded candidates; they do not imply exhaustive catalog search. Optional fields and incomplete pages remain explicit in the typed contract.

Home uses different song and collection sources depending on the platform and catalog. See [Home capabilities](../m14u/web/src/services/music/README.md#home-capabilities) for the shelf labels and empty, unsupported, and retry states.

## Verification and adoption

Use the [acceptance evidence guide](MAINTENANCE.md#acceptance-evidence) when reporting the results of these checks.

The optional metadata cache bounds entry count and in-flight work. Shared requests retain independent cancellation for each subscriber; abandoning all subscribers aborts their transport and prevents late results entering the cache. Cache keys include locale and page parameters. The selected-artist helper interleaves one source page per artist with independent cursors, bounded concurrency and explicit partial failures.

Run `pnpm test:music`, `pnpm typecheck` and `pnpm lint` from `m14u/` for the client gateway. Provider changes also require the catalog/backend suites documented in the [project guide](../m14u/AGENTS.md#verification). JioSaavn live checks stay separate from offline tests.

| Stage | Required checks and follow-up |
| --- | --- |
| Offline validation | Deployment, APK, and youtubei.js update workflows run `pnpm test:music` before proceeding. Catalog fixtures exercise YouTube search and playlist continuations and charts. Local `pnpm test` runs [Home browser checks](../m14u/scripts/README.md#checks) with provider requests intercepted. |
| Before production deployment | `pnpm test:live:smoke` blocks deployment if JioSaavn search or playable ranges fail. Use `pnpm test:live` when changing JioSaavn discovery and metadata behavior. Run the [live YouTube probe](../m14u/scripts/README.md#live-youtube-release-probe) manually on the clean candidate for critical changed YouTube operations, including affected paths after a youtubei.js update. The release owner holds the affected release on a confirmed regression or missing critical evidence until a repeat from a clean vantage or a supported control establishes the result. Optional browse variants are advisory. |
| After deployment | The [deployment verification](SETUP.md#hosting-and-android-tooling) checks the deployed bundle and provider origins. After revision verification, repeat the affected YouTube probes against the hosted Worker and smoke-test changed Home lanes. Confirmed regressions require release-owner triage and a rollback or forward-fix decision. Optional browse and inconclusive manual results stay outside automated rollback. |
| Android device | Require candidate evidence from the [device checklist](CAPACITOR.md#build-and-verify) when native playback, resolver delivery, or collection queue handoff changes. Record the APK build, served web revision, OS/device and resolver capabilities alongside playback, queue order, background controls and affected fallback/recovery results. |

For changed YouTube stream resolution, run the [resolver live smoke](LIVE-RESOLVER-SETUP.md#smoke-testing-and-automated-ci-syncsigning) alongside the applicable metadata probes. Use the device checklist for native playback evidence.

For a changed Home flow, record the catalog and expectations for each affected lane. On JioSaavn web, exercise For You, Quick picks, language picks, artist and album search shelves, and affected featured, chart, mood and genre collections. On Android YouTube, check search-backed shelves and chart-fed collections, including mood and genre results that match category and language evidence. Check Open Audio's supported empty states when affected. Seed a local playlist and listening history for Your playlists, Recently played and Your Mixes. Open a representative card and check provider identity and the changed details, load-more, play or import action. For import, verify the selected local destination reopens with the expected source order. Keep sparse states, duplicate occurrences and import atomicity covered offline. Use the [JioSaavn repair runbook](../m14u/jiosaavn/docs/REPAIR.md) for upstream, CDN or origin failures.

The app composition shares one lazy IndexedDB repository across catalog modes. Use the [Home and playlist contracts](../m14u/web/src/services/music/README.md#home-and-user-playlists) for application and future rendering work. The data boundary leaves playback and the Android native service with their existing owners.

The Home sheet opens provider-supplied artist albums, YouTube channels, and artist galleries on mobile and desktop. YouTube channel cards in Explore open the sheet. Web users can browse YouTube details and see that playback is available in the Android app. See the [Home detail contract](../m14u/web/src/services/music/README.md#home-adoption).

The desktop library reads local playlists and saved provider references together. Its metadata requests follow the active catalog policy and return per-reference failures while preserving saved membership. See the [saved library contracts](../m14u/web/src/services/music/README.md#saved-library).

## Implementation verification (2026-12-09)

The offline gateway suite covers adapters, origin failover, cursor scoping, cancellation, deadlines, local repository operations, cache isolation and selected-artist traversal. Catalog fixtures exercise paged routes and basic YouTube song lookup. Typecheck, lint, build, UI, catalog, resolver, resolver-smoke and deployment suites passed. The JioSaavn implementation also passed its offline backend suite, local diagnostics and the separate seven-test live integration suite.

Read-only live probes passed through the local YouTube Worker and new client adapter for song search and its continuation (30 then 26 rows). Equivalent JioSaavn adapter probes returned two 20-row pages while following the server's continuation page number. YouTube single-song lookup passed through the new client adapter with a provider-qualified reference, title, uploader credit and artwork; unavailable fields stayed null.

These checks do not certify every YouTube browse renderer, production deployment health, real-browser IndexedDB lifecycle or Android playback. The checks in this dated implementation record cover the original gateway. See [client ownership](#client-ownership) for current adoption.

## Review hardening

The gateway rejects nonempty pages containing no valid entities so initial requests can fail over to a healthy same-provider origin. Partially valid pages retain `rows-omitted` while preserving known source exhaustion; omission is distinct from a stalled cursor.

The gateway opts into JioSaavn `pagination=gateway-v1`, which uses an effective maximum window of 40 rows, including when a caller requests 100, so upstream row caps cannot make continuation skip songs. The server reports that effective limit in pagination metadata. Playlist limits and non-opt-in legacy search requests retain their independent limit/offset contracts.

Stored snapshots are validated before returning data or applying updates, including song fields and provider-qualified references. Corrupt data produces a typed storage error and is not overwritten. Older valid snapshots without `saved` remain supported. Listening history retains the latest 10,000 appended entries to bound the single-snapshot repository. Concrete adapter event fixtures cover blocked opens, version-change reopening, transaction aborts and corrupted data; these complement, rather than replace, real browser/device verification.

YouTube playlist search and traversal use YouTube Music (`WEB_REMIX`) in the new routes. The paged response carries playlist metadata across stateless continuation cursors, so a continuation does not re-fetch legacy metadata. Live gateway probes verified 100+24 rows and exhaustion for a 124-track playlist. Existing legacy routes retain their own contracts.

Final review hardening rejects sparse arrays at every stored level and validates complete caller collections before storage, returning `invalid-input` for invalid caller data. New YouTube Music routes retain provider artist names without the legacy synthetic Topic suffix.

After the third review, opt-in YouTube song search, artist-song and playlist pages preserve all linked artist credits. Regression tests verify exact provider names and filtering by the second credited artist. Legacy response mapping remains unchanged. Final independent review scores before this fix were Sol 98/100 and Gemini 99/100; the fix was verified locally without a fourth scoring round.
