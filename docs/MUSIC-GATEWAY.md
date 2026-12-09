# Music gateway

The music gateway supplies typed entity data and user playlists to the app. [App composition](../m14u/web/src/services/music/appCollections.ts) uses the existing provider URLs, catalog policy, Home discovery, and IndexedDB adapter. Home and the boot-registered [console](CONSOLE-API.md#music-collections) share this composition. Legacy list loads and playback keep their current owners. The Home hook adds typed collection lanes alongside existing song discovery.

## Boundaries

- The public client entry point is [`services/music/index.ts`](../m14u/web/src/services/music/index.ts); see its [usage and contracts](../m14u/web/src/services/music/README.md).
- Platform-independent domain and orchestration code receives policy, HTTP, storage and playback behavior as dependencies. Browser storage belongs to a concrete adapter. Android's native service remains authoritative for background playback.
- Typed metadata uses JioSaavn on the website, YouTube on Android, and JioSaavn during active Android F3 fallback. Open Audio remains served by the existing client; typed entity operations report `unsupported` there.
- Provider-qualified references identify songs, albums, playlists and artists. An origin retry retains the same identity. A song on a different provider is a separate identity, never an implicit replacement for a saved song.
- Local library data and generated mixes require no account or synchronization backend. Initializing a new repository does not automatically import or modify existing player-store data.
- External metadata enrichment (Spotify, Last.fm, MusicBrainz and Wikimedia), cloud accounts, hosted sharing, downloads and UI migration are outside this implementation.

## Provider capabilities

The catalog Worker's additive YouTube routes expose single-song lookup and paged search, playlist and artist-song results without changing legacy response shapes. See the [backend route reference](../m14u/web/src/backend/README.md). Cursors are operation-bound opaque values; callers must retain the original query/entity/filter/locale and must not move cursors between providers.

JioSaavn retains its existing independent metadata origins and paged routes. Playlist responses preserve the provider-reported count independently from returned rows; see the [service route contracts](../m14u/jiosaavn/README.md). Unknown totals remain unknown, and provider counts do not establish the number of playable songs.

Mood discovery initially uses provider searches with language/mood terms. Such searches provide candidates rather than verified track-level mood or language labels. Local membership and history filters operate over supplied/loaded candidates; they do not imply exhaustive catalog search. Optional fields and incomplete pages remain explicit in the typed contract.

## Verification and adoption

The optional metadata cache bounds entry count and in-flight work. Shared requests retain independent cancellation for each subscriber; abandoning all subscribers aborts their transport and prevents late results entering the cache. Cache keys include locale and page parameters. The selected-artist helper interleaves one source page per artist with independent cursors, bounded concurrency and explicit partial failures.

Run `pnpm test:music`, `pnpm typecheck` and `pnpm lint` from `m14u/` for the client gateway. Provider changes also require the catalog/backend suites documented in the [project guide](../m14u/AGENTS.md#verification). JioSaavn live checks stay separate from offline tests.

The app composition shares one lazy IndexedDB repository across catalog modes. Use the [Home and playlist contracts](../m14u/web/src/services/music/README.md#home-and-user-playlists) for application and future rendering work. The data boundary leaves playback and the Android native service with their existing owners.

The desktop library reads local playlists and saved provider references together. Its metadata requests follow the active catalog policy and return per-reference failures while preserving saved membership. See the [saved library contracts](../m14u/web/src/services/music/README.md#saved-library).

## Implementation verification (2026-12-09)

The offline gateway suite covers adapters, origin failover, cursor scoping, cancellation, deadlines, local repository operations, cache isolation and selected-artist traversal. Catalog fixtures exercise paged routes and basic YouTube song lookup. Typecheck, lint, build, UI, catalog, resolver, resolver-smoke and deployment suites passed. The JioSaavn implementation also passed its offline backend suite, local diagnostics and the separate seven-test live integration suite.

Read-only live probes passed through the local YouTube Worker and new client adapter for song search and its continuation (30 then 26 rows). Equivalent JioSaavn adapter probes returned two 20-row pages while following the server's continuation page number. YouTube single-song lookup passed through the new client adapter with a provider-qualified reference, title, uploader credit and artwork; unavailable fields stayed null.

These checks do not certify every YouTube browse renderer, production deployment health, real-browser IndexedDB lifecycle or Android playback. No deployment, UI adoption, existing-data migration or native playback changes were performed.

## Review hardening

The gateway rejects nonempty pages containing no valid entities so initial requests can fail over to a healthy same-provider origin. Partially valid pages retain `rows-omitted` while preserving known source exhaustion; omission is distinct from a stalled cursor.

The gateway opts into JioSaavn `pagination=gateway-v1`, which uses an effective maximum window of 40 rows, including when a caller requests 100, so upstream row caps cannot make continuation skip songs. The server reports that effective limit in pagination metadata. Playlist limits and non-opt-in legacy search requests retain their independent limit/offset contracts.

Stored snapshots are validated before returning data or applying updates, including song fields and provider-qualified references. Corrupt data produces a typed storage error and is not overwritten. Older valid snapshots without `saved` remain supported. Listening history retains the latest 10,000 appended entries to bound the single-snapshot repository. Concrete adapter event fixtures cover blocked opens, version-change reopening, transaction aborts and corrupted data; these complement, rather than replace, real browser/device verification.

YouTube playlist search and traversal use YouTube Music (`WEB_REMIX`) in the new routes. The paged response carries playlist metadata across stateless continuation cursors, so a continuation does not re-fetch legacy metadata. Live gateway probes verified 100+24 rows and exhaustion for a 124-track playlist. Existing legacy routes retain their own contracts.

Final review hardening rejects sparse arrays at every stored level and validates complete caller collections before storage, returning `invalid-input` for invalid caller data. New YouTube Music routes retain provider artist names without the legacy synthetic Topic suffix.

After the third review, opt-in YouTube song search, artist-song and playlist pages preserve all linked artist credits. Regression tests verify exact provider names and filtering by the second credited artist. Legacy response mapping remains unchanged. Final independent review scores before this fix were Sol 98/100 and Gemini 99/100; the fix was verified locally without a fourth scoring round.
