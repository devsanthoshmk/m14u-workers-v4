# Client music gateway: research and implementation plan

Date: 2026-12-09. Status: proposal, not implemented. Based on the current working tree (including pre-existing uncommitted changes), installed youtubei.js 16.0.1, and linked primary sources. No production availability or device-playback certification is implied.

Implementation scope was subsequently narrowed: external metadata enrichment and UI/store migration are excluded. See the current [gateway guide](../MUSIC-GATEWAY.md) for delivered capabilities and integration boundaries. This research proposal remains historical context.

## Scope and ownership

The application needs one TypeScript entry point between UI/application consumers and independent provider services. The client owns provider/platform policy, normalization, validation, origin failover, optional cross-provider matching, local libraries/mixes, filtering, caching and errors. Keep JioSaavn Vercel/Worker/Render and YouTube services separate. Do not introduce accounts, cloud library storage, synchronization, hosted sharing or a server mix engine. Open Audio remains a future adapter. Native Android retains background resolution/playback authority: a WebView facade cannot execute when the OS suspends it.

Current reusable pieces: `services/catalog/{apiClient,policy,search}.ts`, `services/jiosaavn/{jiosaavn,saavnFallback,saavnDiscovery,saavnQueue}.ts`, `services/homeDiscovery.ts`, `services/lyrics.ts`, `lib/modules/resolveTrack.ts`, player and search/list stores. Existing policy defaults Android to YouTube and web to JioSaavn; explicit Android JioSaavn selection would be a separate intentional policy change. Existing list store is YouTube-specific. Wrap and gradually migrate these modules rather than build competing fallback/queue systems.

## Findings that affect the plan

1. **Pagination exists upstream.** Installed youtubei.js Music Search has `getMore(shelf)`, filtered `getContinuation()` and `has_continuation`. Continuations expose subsequent tokens through parsed content. Generic YouTube playlists expose `getContinuationData()`/`getContinuation()`. Current handlers discard continuation metadata and return arrays or a bounded accumulated prefix. These are small provider-route gaps, not a reason for a unified server. [Pinned Search source](https://raw.githubusercontent.com/LuanRT/YouTube.js/v16.0.1/src/parser/ytmusic/Search.ts), [pinned Playlist source](https://raw.githubusercontent.com/LuanRT/YouTube.js/v16.0.1/src/parser/youtube/Playlist.ts).
2. **YouTube moods are accessible as discovery content.** Music client has `getExplore()` and `getHomeFeed()`; HomeFeed supports `filters`/`applyFilter`. Explore exposes navigation buttons and carousel shelves. A dedicated mood category requires the returned navigation params and the appropriate browse endpoint; there is no installed high-level `getMoodCategories()` helper. Maintainer-repo issue #1016 describes `FEmusic_moods_and_genres` and `FEmusic_moods_and_genres_category`. Treat these internal routes as experimental, validate real payloads, and prefer returned endpoints over hardcoded tokens. [Explore source](https://raw.githubusercontent.com/LuanRT/YouTube.js/v16.0.1/src/parser/ytmusic/Explore.ts), [HomeFeed source](https://raw.githubusercontent.com/LuanRT/YouTube.js/v16.0.1/src/parser/ytmusic/HomeFeed.ts), [issue and author resolution](https://github.com/LuanRT/YouTube.js/issues/1016).
3. **Metadata is available beyond current handlers.** Installed MusicImmersiveHeader includes description; TrackInfo exposes related content/lyrics; generic VideoInfo exposes `music_tracks` with song/artist/album/license and provider references. These fields are optional and describe different things (uploader vs performer, video vs recording). Expose available structured fields first; do not treat video descriptions as verified credits. [Header source](https://raw.githubusercontent.com/LuanRT/YouTube.js/v16.0.1/src/parser/classes/MusicImmersiveHeader.ts), [TrackInfo source](https://raw.githubusercontent.com/LuanRT/YouTube.js/v16.0.1/src/parser/ytmusic/TrackInfo.ts), [VideoInfo source](https://raw.githubusercontent.com/LuanRT/YouTube.js/v16.0.1/src/parser/youtube/VideoInfo.ts).
4. **JioSaavn already exposes catalog metadata and paged routes.** `jiosaavn/core/routes.mjs` supports songs/albums/playlists/artists, discovery and lyrics. `normalizePlaylist` reads upstream `list_count`, but the playlist route overwrites `songCount` with loaded length. Preserve the upstream count separately and report loaded count independently. Page semantics and counts still need live verification by route/origin.
5. **No inspected service supplies the application's entire compound query.** Personal membership/history live locally; provider search and curated discovery supply remote candidates. Compose those operations inside the client. Do not infer an exhaustive global mood classifier from a mood playlist/search result. Spotify is not a suitable required source; see the separate [metadata source research](client-metadata-sources.md).

## Public client contract

Proposed location: `web/src/services/music/` with `index.ts` exporting the facade. Internals: `domain.ts`, `gateway.ts`, `policy.ts`, `errors.ts`, `pagination.ts`, `adapters/{youtube,jiosaavn}.ts`, `enrichment/`, `local/`. UI and application code imports only public exports. Retain existing player/bridge contracts behind adapters during migration.

```ts
type Provider = 'youtube' | 'jiosaavn';
type EntityKind = 'song' | 'album' | 'playlist' | 'artist';
type Ref = { provider: Provider; kind: EntityKind; id: string };
type Total = { value: number; accuracy: 'exact' | 'estimated'; scope: 'provider' | 'filtered' } | null;
type Page<T> = {
  items: T[];
  nextCursor: string | null;
  pageCount: number;
  total: Total;
  completeness: 'complete' | 'partial' | 'unknown';
};
type Result<T> =
  | { ok: true; data: T; warnings: Warning[] }
  | { ok: false; error: MusicError };
```

Use discriminated Song/Album/Playlist/Artist types, validated nonempty IDs, seconds for durations, explicit nulls for absent metadata, structured credit roles and arrays of artists. Song ref is stable; album/artist refs are independent. Preserve display origin, source links, external MBID/QID/ISRC, and per-field provenance for enriched text. A separate PlaybackResolution union returns native reference/direct expiring source/unavailable. It must not pretend every catalog item has a browser stream.

Suggested operations: `search`, `getSong`, `getAlbum`, `getPlaylist`, `getArtist`, `getArtistSongs`, `discover`, `recommend`, `getLyrics`, `getSongInfo`, `getArtistInfo`, `resolvePlayback`; plus `library.*` for local transactions. Every remote operation accepts AbortSignal and an explicit request context. Missing optional metadata is null, not a fabricated empty success. Unsupported operations return typed unsupported results/capabilities.

## Identity and failover

Distinguish three concepts: provider identity (which recording/result), service origin (which mirror serves that provider), and playback substitute (another provider's candidate). Retrying JioSaavn Vercel on Worker retains identity. Matching a YouTube song to JioSaavn creates a separate related ref with confidence/evidence; it never overwrites queue, favorite or history IDs. Reject uncertain matches and incompatible live/remix/cover/language/duration versions. Exact ISRC helps but is not a universal guarantee of identical release/edit. Metadata enrichment never silently changes playback provider.

Preserve Android YouTube/native policy and existing F1/F3 recovery behavior initially. Origin/capability health is per operation and origin with bounded TTL; a missing lyrics record must not open an audio circuit breaker. Retry network/timeouts/429/5xx within a total deadline; honor Retry-After. Invalid input, cancellation and real not-found have distinct handling. A missing route can trigger capability eviction/origin failover. Use one single-flight request per cache key, cancel stale consumer work, and ensure aborting one subscriber does not cancel other subscribers. Bound concurrency, retries and cache sizes. Do not persist signed audio URLs as library identity. Do not expose secrets in browser bundles or logs.

## Pagination implementation

Add opt-in/versioned provider-specific paged routes so existing array consumers remain compatible. Each response returns only one page. The client normalizes JioSaavn page/limit into its opaque cursor and YouTube continuation into the same public Page shape. Cursor internals bind provider, operation, entity/query, filters, locale, endpoint type, session context if required, and expiry/version. Changing filters or locale invalidates it. Never reuse a token on another provider or origin unless proven compatible.

For YouTube, expose a small bounded cursor envelope containing the required upstream continuation and allowlisted client context, and reconstruct/execute the allowlisted operation in each request. Do not serialize private class instances, rely on Worker isolate memory, accept arbitrary endpoint URLs, or repeatedly fetch all earlier pages. Spike raw continuation extraction and required visitor/session context against pinned 16.0.1 first. Tokens are untrusted: length/schema bounds, fixed operations and existing request budgets; sign only if the envelope conveys server-controlled authority. If the upstream requires durable session state, explicitly assess that finding before choosing a small session cache; do not silently add persistent infrastructure.

For grouped search, keep independent cursors for songs/albums/artists/playlists and lazy-load each section. For selected artists, keep a cursor and bounded buffer per artist; merge fairly with bounded concurrency. Deduplicate candidate feeds by provider ref but preserve legitimate duplicate playlist occurrences with occurrence IDs. For partially filtered pages, fetch additional source pages up to a budget, return partial status and a resumable composite cursor; an empty filtered batch does not imply exhaustion.

## Counts

Expose page size, accumulated displayed count (client), provider total and filtered total as different values. Preserve upstream `list_count` for JioSaavn rather than overwrite it; normalize numeric validity, retaining zero. YouTube `info.total_items` is localized text and may not be exact: parse only supported formats with known semantics; otherwise retain raw label internally and return unknown/estimated total. Provider totals may include inaccessible/deleted rows and are not automatically playable totals. Local playlist counts can be exact. A filtered total is exact only after exhaustive evaluation of a stable collection. Never call loaded length the collection total. Stop via continuation exhaustion rather than guessed totals; detect repeated cursors/pages and concurrent playlist mutation.

## Mood, language and compound filters

First ship provider-specific strategies: JioSaavn browse mood collections; YouTube language+mood song/playlist queries such as `sad Tamil songs`, `happy English songs`, or `motivational Tamil songs`. Optional YouTube Explore/Home/category integration follows live validation. Return strategy provenance (`curated`, `query`, `local-tag`) and requested language/mood; query text is not proof of returned track language or mood. Use small locale query templates and cache by provider/language/mood. No cross-provider mood consistency requirement.

Local likes/playlist membership/history/selected artists combine with provider candidates in the gateway. Define OR within selected artists/moods and AND between filter groups initially; make this explicit in the API. Language-tagged JioSaavn tracks can be filtered more strictly; unknown YouTube language remains unknown. Curated/search relevance is sufficient for Explore, while filtering an arbitrary personal collection requires known tags or conservative membership in fetched mood candidates. Report partial/approximate scope rather than promise exhaustive results. No separate unified query server is needed.

## Metadata enrichment and local data

Provider metadata is immediate and sufficient to render/play. Enrichment runs on demand for Now Playing/artist detail and cannot delay playback. First expose existing JioSaavn credits/release fields and YouTube optional header/structured music metadata; then MusicBrainz core identity/credits and Wikidata-linked Wikipedia biography when confidence is adequate. Preserve performer/composer/lyricist/uploader distinctions. Follow matched MBID relations/QIDs before fuzzy artist-name searches. Missing coverage leaves null. There is no complete free database of every song or guaranteed biography.

Keep enrichment provenance, confidence, source URL, attribution/license and fetched time per field. Respect MusicBrainz's request identification and one-request/second guidance; validate browser CORS and identification behavior, Android WebView origins, and selected Wikimedia APIs before committing to direct fetches. If an endpoint requires protected credentials or cannot support browser transport, use an optional narrow provider proxy, not a new unified backend. See [metadata research](client-metadata-sources.md) for Spotify/Last.fm restrictions and licenses.

Use a versioned IndexedDB repository for playlists, saved albums/artists, history and generated mix snapshots. Keep small settings in existing localStorage stores. Migrate current favorites/history with stable original IDs and transactional, idempotent schema upgrades. Test storage failure/quota, export/recovery and Android origin changes. Store playlist occurrence IDs and ordering explicitly. Local caches have TTL/size limits; personal library entries do not disappear with cache expiry. No cloud account/sync/sharing implementation is in scope.

## Minimal server work

| Change | Why client-only work cannot supply it |
| --- | --- |
| Opt-in YouTube search/playlist/artist-song continuation routes | Existing responses omit upstream tokens/context. |
| Correct JioSaavn playlist count and additive pagination metadata | Route discards upstream total; client cannot recover discarded data. |
| Optional YouTube Explore/category and richer song/artist metadata routes | Internal API/browser transport and fields are currently hidden behind handlers. Query-based moods can ship without Explore. |
| Optional narrow enrichment transport | Only if live CORS/identification/credential requirements demand it; not required for the initial gateway. |

No unified server, accounts, cloud personal library or server-generated mixes are proposed.

## Delivery sequence and acceptance

1. **Contract inventory/spikes:** fixture actual origin payloads; verify continuation and page bases/end conditions; browser/WebView transport checks; confirm counts, mood category navigation and descriptions. Separate capability presence from live success. Output adapter matrix and fixtures.
2. **Facade skeleton:** domain validation, policy, operation-scoped transport/error/cache handling; wrap current search/details/playback without changing platform behavior. Acceptance: consumers get typed success/partial/error and provider IDs survive fallback.
3. **Paged contracts and counts:** small backwards-compatible provider route changes, then client cursors, per-section search and collection pagination. Acceptance: no replay-from-page-one, false totals, repeated-page loops or stale filter results.
4. **Local repository/filter engine:** migrate existing data, add local collection operations and multi-artist traversal, mood query strategies and local mixes. Acceptance: saved IDs and playlist ordering survive reload/migration; partial results are explicit.
5. **Optional metadata/discovery enrichment:** provider fields first, then open-data adapters. Acceptance: ambiguous matches stay unmatched; source credits render; enrichment failure cannot stop playback.
6. **Consumer migration:** move Home/Search/list stores and playback selection to public facade incrementally; keep native service ownership, existing fallback notice/opt-out and console harness. Remove duplicated transport/policy only after all callers move.

Meaningful verification: provider contract fixtures; cancellation/shared-flight behavior; origin fallback versus cross-provider substitute identity; 429 and timeout budgets; pagination with inaccessible/duplicate rows and zero/unknown totals; local filter partial scans; ambiguous cover/live versions; IndexedDB upgrades/quota. During implementation run repo-required lint/typecheck/UI/catalog/Worker checks, relevant JioSaavn offline suites and separate live integration for affected routes/adapters. Android device checks must exercise screen-off transitions, native fallback, queue identity and background resolution; browser tests do not cover them. Update subsystem docs/contracts/console commands and help when implementation changes behavior.

This research task changes documentation only. No runtime implementation, tests, deployments or backend unification were performed.
