# Music gateway

The gateway provides typed search, metadata, lyrics, recommendations, playback resolution, and local library operations. Home and the console share the [app composition](appCollections.ts) and [Home services](homeCollections.ts). The shared gateway also accepts injected provider, storage, playback, and platform policy adapters. See [current client ownership](../../../../../docs/MUSIC-GATEWAY.md#client-ownership) and the [extension workflow](../../../../../docs/MUSIC-GATEWAY-PLAN.md#adding-a-retrieval-route-or-explore-action) for new retrieval routes and consumer actions.

## Construct a gateway

Construct this at the application boundary, where browser or Android capabilities are available. The public exports are in [index.ts](index.ts). The application-specific helpers live in [appAdapters.ts](appAdapters.ts).

```ts
import {
  createHttpMusicGateway, createIndexedDbLibrary, jsonFetchTransport, webMusicPolicy,
} from '@/services/music';
import { appMusicOrigins, createAppPlaybackPort } from '@/services/music/appAdapters';

const music = createHttpMusicGateway({
  policy: webMusicPolicy,
  origins: appMusicOrigins(),
  transport: jsonFetchTransport(globalThis.fetch.bind(globalThis)),
  repository: createIndexedDbLibrary(globalThis.indexedDB),
  playback: createAppPlaybackPort(),
  cache: {}, // Optional per-provider TTL cache and shared in-flight requests.
});

const controller = new AbortController();
const request = { query: 'Tamil acoustic', kind: 'song' } as const;
const first = await music.search(request, { signal: controller.signal });
if (first.ok && first.data.nextCursor) {
  const next = await music.search(
    { ...request, cursor: first.data.nextCursor },
    { signal: controller.signal },
  );
  // Use next.data only when next.ok is true.
}
```

Use `androidMusicPolicy` for the Android default and pass native capabilities to `createAppPlaybackPort` at composition. A caller can supply an explicit policy to allow both providers and opt into the existing Android JioSaavn fallback. The playback port delegates to the existing resolver, which still checks Android fallback access and chooses the native reference when available. The Vite dev browser uses the JioSaavn client's [same-origin API and audio paths](../../../../../docs/SETUP.md#web-development) for gateway requests. Device playback and queue ownership stay with the existing player and Android service. You can also use `createMusicGateway` with your own provider adapters, an async repository and an optional playback port.

## Application entry points

`appMusic.collections()` captures the typed gateway for one catalog operation. Application stores call `appMusic.explore`, `appMusic.suggest`, and `appMusic.lists`. Explore converts typed gateway results to the existing store rows, including blended results for YouTube all, channel, video, and sort requests. Suggestions deduplicate repeated trailing parenthetical or bracketed edition suffixes before returning up to eight unique strings. The lyrics panel calls `appMusic.lyrics`. Home calls `appMusic.home` for recommendations, Open Audio featured tracks, JioSaavn language shelves, Quick picks, and For You. These operations preserve the existing screen and store contracts. JioSaavn Home shelves keep the rollout-gated metadata requests in [the song shelf service](homeSongShelves.ts). The app composition supplies Explore enrichment and queue recommendations. Lyrics uses LRCLIB exact lookup, then validated search candidates, and retries with the first comma-separated primary artist when the full artist string returns 404 or no candidates. Matching uses normalized title and artist identity and a 15-second duration tolerance when known. LRCLIB matching rejects candidates with mismatched title or album version qualifiers. JioSaavn plain lyrics use the typed provider adapter when there are no matched synced lines or instrumental result. Android requires the JioSaavn fallback setting to be enabled for provider lyrics.

### List compatibility

Existing list commands accept bare YouTube IDs. Album, artist, and playlist commands also accept `jiosaavn:<id>`. [List compatibility](appLists.ts) resolves a provider-qualified reference at the application boundary. Album and artist lookups retain track and album metadata where supplied. A playlist opens one page by default. Passing `all: true` follows up to 12 continuations inside one 15-second request budget and reports a continuation when more rows remain. The headless list store serves console commands and tests through `useListStore.getState()`. It keeps its existing presentation shape, cancels on a newer load or Clear, and commits only the current result. Typed YouTube channel and artist gallery operations validate references and map provider responses to list items.

## Application discovery

Call `getAppMusicGateway()` from [app composition](appCollections.ts) to capture the active catalog. The primary web JioSaavn selection and Android session fallback reuse the same gateway, provider adapter, cache, and metadata origin policy. The Android selection requests recovery through the existing catalog policy.

- `discoverSongs(intent, signal?)` and `discoverPlaylists(intent, signal?)` take optional mood, genre, languages, limit, and cursor. For JioSaavn, a single mood or genre can use matching browse groups before search. Song discovery reads up to two matching playlists. Search starts up to three language queries and one combined query, with two concurrent requests and provider-qualified deduplication within each result.
- Pass `nextCursor` with the same intent and captured gateway to advance the active branches. Discovery retries branches with recoverable failures at their last position and re-reads provider pages when the merged limit leaves unused rows. Provider cursors keep their original origin. A re-read of an initial page still follows the provider's initial origin policy.
- Results include `items`, successful `strategies`, per-branch `errors`, `status`, and `completeness`. Status is `ok` for rows without request failures, `empty` for a clean zero-row result, and `partial` when a branch succeeds and another returns a request error, including zero-row results. An entirely unsupported operation returns `unsupported`. If every viable branch fails, the status is `failed`. Invalid input, cancellation, and the overall deadline still return a failed `Result`. Completeness is `partial` while there is a cursor, `complete` on known exhaustion, and `unknown` when exhaustion could not be established.
- `discoverRecommendations(intent, signal?)` tries provider recommendations for an eligible seed, then searches by artist, then title. When those attempts yield no usable rows, it interleaves searches for up to three listening languages or uses a general top-music query. It excludes the seed and returns a failed `Result` if fallback searches fail and yield zero usable rows. Recommendations are bounded and return a null cursor. The Android Home helper applies the existing app language ranking. Open Audio uses the featured feed for unseeded recommendations. Optional intent or seed tags use up to two song searches before artist and title fallback.
- `chartPlaylists(region?, signal?)` reads the official YouTube chart playlists. The argument defaults to `ZZ` (Global). Home uses this default in YouTube mode. JioSaavn Home charts use the existing gated browse contract.

## Provider contracts

| Operations | JioSaavn | YouTube | Open Audio |
| --- | --- | --- | --- |
| Search by kind | Songs, albums, artists, playlists | Songs, albums, artists, playlists | Songs |
| Details | Song, album, artist, playlist | Song, album, artist, playlist | Typed unsupported result |
| Track pages | Playlist and artist cursors, album track snapshot | Playlist and artist cursors, album track snapshot | Typed unsupported result |
| Recommendations | Provider suggestions | Up next | Related recordings for supported seeds |
| Lyrics | Provider lyrics | Typed unsupported result | Typed unsupported result |
| Playback | Injected resolver | Injected resolver | Existing app player handoff |

YouTube song details expose basic video metadata. The uploader appears as a credit without an artist reference. YouTube single-song lookup uses public oEmbed metadata and may have no duration or music-artist identity; its author is an uploader credit. Search and artist or playlist paging return a single provider page. YouTube playlist details return metadata and track rows from one paged YouTube Music request. Each continuation returns the same playlist name, artwork and provider count when available. The gateway uses provider-sized pages on YouTube and for JioSaavn artist songs. The optional `limit` applies to JioSaavn search and playlist requests. YouTube paging accepts `locale.language` and `locale.region`, defaulting to `en` and `US`. JioSaavn search accepts optional `languages`, forwards up to three supported JioSaavn languages, and scopes continuation cursors to those normalized languages. Normalized entity artist credits prefer `artists.primary` when non-empty, drop `starring`, `actor`, and `actress` roles when falling back to `artists.all`, and deduplicate credits by artist ID and lowercase name. Artist normalization reads `albums` or JioSaavn `topAlbums`.

Each reference consists of a provider, an entity kind and a raw provider ID. Continue with the exact original search or entity, provider and applicable page parameters. Cursors bind to the originating API and request. Keeping a continuation on its origin preserves page consistency during an outage. To switch origins after a continuation fails, start a new traversal. Initial JioSaavn metadata requests try Vercel and then the Worker on transient failure, malformed responses or an unavailable route. Entity-specific missing responses are terminal. The transport never reissues a request to a different provider. Each attempt and operation has a deadline and accepts cancellation. A rate-limit error retains `Retry-After` when available.

`pageCount` is the number of normalized rows returned. `total` describes the provider's collection or result estimate, when present. It can include unavailable rows. `complete` means the provider reports exhaustion. Older JioSaavn builds without pagination metadata return an unknown page boundary and no continuation. Playlists preserve duplicate occurrences. Search-backed discovery builds a query from a requested language and mood and returns that strategy alongside the candidate page. Language and mood terms alone do not establish track-level labels.

Use `getSelectedArtistSongs` to interleave one page per selected artist, with at most three requests in flight. Its continuation tracks each source separately and retains failed positions for retry. Callers receive per-artist failures with any successful candidate rows.

## Local library

The IndexedDB adapter opens a versioned database on first use. A read-write transaction updates the snapshot atomically, including ordered collection occurrences, liked songs, saved album/artist/playlist references and listening history. Existing player-store data requires a separate migration. A storage failure returns a typed result. A composition root can substitute any repository that implements atomic `update`.

Filters operate on supplied candidates. They combine likes, collection membership, listening history, artist credits and known language. Selected artists match any listed reference. A filtered page keeps the supplied continuation and has no filtered total. `library.mix` returns a bounded, deduplicated list in input order. Save a mix with `saveCollection` when a persistent snapshot is wanted.

Run `pnpm test:music`, `pnpm typecheck` and `pnpm lint` from [m14u](../../../../README.md). The offline gateway tests inject transport and repository fixtures.

## Recording links

The existing local snapshot can store up to 2,000 verified links from an original song reference to an alternate song. Each entry carries normalized alternate metadata and the verification time. The gateway retains the newest verification for each original song and target provider. Previous snapshots without links are readable.

Android row fallback can reuse a link up to 30 days old. The lookup has a short deadline and reruns recording matching against the current seed. An absent, expired, or unsuitable link leads to a search using the same JioSaavn adapter as normal catalog operations. The generation-checked playback path confirms a link after positive progress on the alternate. A native error on a mapped alternate triggers a typed JioSaavn details check. A `not-found` invalidates the exact stored verification by original reference, alternate reference, and timestamp. Transient failures retain the link. Links enrich alternate source selection while the queue, favorites, and playlists retain their original references. Store source URLs and outage state in runtime playback.

## Boundary validation

Nonempty pages whose rows are all invalid return `invalid-response` and can trigger initial same-provider origin failover; valid empty pages remain successful. Dropping some rows preserves known source exhaustion, while stalled continuation remains unknown. JioSaavn search clamps requested limits to an effective 40 rows; follow the returned cursor rather than constructing page numbers.

Local snapshots are validated before reads and updates. Corrupt data returns `storage` without overwrite; older snapshots missing `saved` default to an empty list. History keeps the latest 10,000 appended entries. The playback boundary lazily loads the existing application resolver and filters malformed, non-HTTPS and non-audio candidates. Known unsupported-format and timeout categories are retained without exposing raw resolver messages.

YouTube opt-in song pages retain all linked artist credits so local artist filters can match any credited artist, including collaborators beyond the first credit.


## Home and user playlists

- `getAppMusicCollections()` captures the active catalog for an operation. Use `search({ kind, query, cursor? })` for typed song, artist, album, and provider playlist candidates. Use `details(ref)` for provider metadata and a cover descriptor, and `tracks(ref, page?)` to read collection or artist songs. Pass the same reference and request parameters with every continuation. The app uses the existing Worker and JioSaavn Vercel → Worker metadata paths.
- `getHomeBrowseCollections(languages?, signal?)` projects gated JioSaavn browse data into typed chart, featured playlist, mood, and genre lanes. YouTube provides official chart playlists. It defaults to listening preferences. The Home lane loaders use typed playlist, album, and song searches for missing mood or genre lanes. Album and artist shelves use typed search. Typed metadata follows the active catalog. Open Audio song discovery uses the existing Worker-backed catalog.
- `entityArtwork` describes round artist images and square song images. YouTube playlists use the cover supplied in search or playlist detail when available. Other collection cover descriptors use the first four ordered song occurrences, including repeated tracks. Home renders a 2×2 grid for multiple distinct URLs, a single full image for one, and a single placeholder when none are available. A track with missing artwork keeps its slot with a null URL. Unfilled slots are `empty` after confirmed exhaustion, `pending` when details or continuation are available, and `unknown` when exhaustion or source order cannot be established. If a page omitted rows, the cover positions are `unknown`. Provider collection artwork remains available as entity metadata. Detail covers use the first page only. A caller can pass a known ordered prefix to `collectionArtwork` if it has already loaded more rows. Building a cover performs zero extra track requests.
- `appUserPlaylists` lists, creates, and edits local playlists through the existing `m14u-music-gateway` IndexedDB repository. Each playlist and track occurrence has its own stable local ID. Remove and move target occurrence IDs. Moving before `null` appends the occurrence. Existing app favorites, queue, listening history, and legacy list state retain their current storage and ownership. Local playlists remain usable across catalog changes on the same storage origin.
- `importInto(id, source, { signal? })` accepts a provider-qualified song, album, or provider playlist reference. It reads the full source before making one atomic append to the latest destination. It skips songs already present by provider and song ID, including earlier duplicates in the same import, and preserves the first-seen source order of added songs. Existing duplicates stay intact. Success reports `added` and `skipped`. Importing the same source again can safely produce zero additions.
- Imports have a 45-second fetch budget and stop at 25 pages or 2,500 normalized rows. A source failure, lost row, changed exact total, stalled cursor, unknown exhaustion, or cancellation before commit leaves the playlist untouched. Source failures retain their typed error and report `progress.loadedCount` and the cursor of the affected page, or the next page when stopped at the page cap. A retry starts a fresh traversal. Cancellation remains effective through IndexedDB transaction commit.
- JioSaavn albums require the reported count to match the returned row count. YouTube albums use `/api/album?trackContract=gateway-v1` to confirm the existing album track snapshot. An older origin or truncated album without a supported continuation can provide details and preview rows, but cannot complete an import. Provider playlists use their own cursor endpoints.

Use [the console quick reference](../../../../../docs/CONSOLE-API.md#music-collections) for runnable commands.


## Saved library

- `appSavedLibrary.read()` reads `{ saved, playlists }` from a single IndexedDB snapshot. Saved provider playlists, albums, and artists have provider-qualified references. Local playlists retain their ID, track occurrences, and cover. Reading this snapshot needs no provider requests.
- `appSavedLibrary.setSaved(ref, saved)` writes membership in one transaction. Saving an existing reference preserves its position. Saving and removing work across catalog modes. Song Favorites remain in the player store.
- `appSavedLibrary.subscribe(listener)` and `revision()` share change notifications with `appUserPlaylists`. Successful save, unsave, create, edit, and import operations notify subscribers after commit in the current app instance.
- `appSavedLibrary.hydrate(refs, { signal })` resolves up to 12 references in input order, with up to three detail requests in flight. Each row keeps its original reference and typed result, including unsupported providers and unavailable entities. The caller can abort stale requests or hydrate another slice. Hydration performs no storage writes.

## Home adoption

[The Home hook](../../hooks/useHomeCollections.ts) owns lane requests, cover scheduling, selected detail, continuation, ordered playback, and mutation refresh. Pass the route's `active` flag and set `loadSongs: false` when existing Home song discovery already supplies the rendered shelf.

The shell uses the same hook with `loadSections: false` to open saved details from any route at any viewport width. This mode loads the local playlist list for the sheet's import controls and skips discovery requests, mix updates, and lane cover hydration.

Artist details retain the albums supplied by the provider even when the artist's track request fails. Selecting an album opens it in the same sheet. Back restores the prior selection and its loaded track pages.

YouTube channel cards in mixed Explore search open the detail sheet. A channel opens with `{ kind: 'provider', ref: { provider: 'youtube', kind: 'channel', id } }` and shows video rows. An artist gallery opens with `{ kind: 'artistGallery', refs }` and groups user artists, related artists, and related playlists. Pass one to twelve YouTube artist references. These targets and their gallery links read YouTube metadata directly. The sheet uses the same playback policy as the queue. On web it disables YouTube track playback and any Play loaded or Play all action that includes a YouTube track. The sheet tells users that YouTube playback is available in the Android app. Playlist imports use the existing catalog and platform policy. Only provider playlists, albums, and artists support saved membership.

### Home capabilities

| Home shelf | Web JioSaavn | Web Open Audio | Android YouTube | Android JioSaavn fallback |
| --- | --- | --- | --- | --- |
| For You / Music picks, Quick picks | For You tries suggestions from a recent JioSaavn track, then language picks. Quick picks uses trending, supplemented by chart playlists or language search | Featured recordings, with bundled tracks when discovery yields none | Android recommendations or catalog search, shared with Quick picks | Same Android layout using the JioSaavn recommendation and search policy |
| Language picks | Available for configured languages | Absent | Absent | Absent |
| Artists, Albums | Artists derive normalized records from active-language trending or top-song credits, falling back to artist search when zero credits exist. Albums use catalog search with the first listening language | Unsupported | Artists derive normalized records from active-language song credits, falling back to artist search when zero credits exist. Albums use catalog search with the first listening language | Same JioSaavn behavior as web |
| Catalog playlists | Deduplicated featured and chart playlist references, with playlist discovery when browse supplies none | Unsupported | Playlist search when charts supply none | Same gated JioSaavn browse and playlist discovery as web |
| Charts | JioSaavn chart playlists from gated browse, with playlist search when a partial browse has no charts | Unsupported | Official Global YouTube chart playlists | Same gated JioSaavn browse as web |
| Moods, Genres | Gated browse groups with search fallback | Unsupported | Search grouped by mood and genre | Same browse and search as web |
| Recent listens mix | One generated mix when eligible history exists | One generated mix when eligible history exists | One generated mix when eligible history exists | One generated mix when eligible history exists |
| Your playlists, Recently played | Local playlists and catalog-filtered history | Local playlists and catalog-filtered history | Local playlists and native history across catalogs | Local playlists and native history across catalogs |

Search shelves show candidates. Mood and genre groups can contain playlists, albums, and songs. Selecting a song starts playback through the existing queue. Selecting an album or playlist opens its collection sheet. The Android catalog badge follows the active route, including temporary JioSaavn fallback. The local playlist shelf offers creation with an empty library. Recently played and the mix are hidden without eligible rows. The mix considers the latest 100 history entries, keeps valid references from the active provider, and displays up to 25 distinct tracks in history order. It does not create a saved playlist.

Home displays shared playlist references under Charts and omits them from Catalog playlists. Empty and unsupported provider shelves are hidden. A supported lane with a request failure can show Retry. Missing JioSaavn rollout approval or fully unusable browse leaves Charts unavailable and starts mood and genre searches. Partial browse keeps every populated lane and searches for missing categories. YouTube chart errors stay on Charts independently of category searches. Filters with no matching songs can suppress Home shelves independently of provider support.

### Lane behavior

- [Category search](homeCategorySearch.ts) searches two topics per missing lane across playlists, albums, and songs. It reads one page per topic and type, with two concurrent requests and a 12-second shared deadline. It starts with the first listening language and tries the second for topics without matches. Each item needs a whole category term in its title, album title, or description. With preferences set, explicit language metadata or a language named in the title must match a selected language. For YouTube results without a language tag or a language named in the title, the search query supplies the language signal. When every pass yields zero usable rows, request failures stay visible for Retry. Results exclude common non-music entries and deduplicate provider references within a topic. Empty topics are hidden.

- JioSaavn Quick picks uses the typed playlist track gateway for bounded chart supplementation when anonymous trending is sparse. See [Home discovery rollout](../jiosaavn/README.md#home-discovery-rollout).
- Settled lanes and loaded covers survive a warm Home reveal for the same catalog and languages. Hide cancels in-flight lanes, details, covers, and uncommitted Home imports. Reveal resumes interrupted lanes and previously requested covers. The mounted Home keeps its legacy scroll-readiness prerequisites. Each auxiliary lane has its own empty, unsupported, and retry state.
- Visible cards may hydrate two covers concurrently. YouTube playlist hydration checks first-page playlist metadata for a cover before deriving one from tracks. Each cover traverses at most two track pages and stops as soon as four known positions are available. JioSaavn playlist covers request four rows per page. The provider controls album snapshot size and YouTube page size.
- Selection uses provider detail and track routes or the local library. Failed Load more keeps existing rows and the cursor for retry. Playback uses the loaded song rows in order and retains the player store's queue policy, including web JioSaavn deduplication. Cross-provider local playlists remain readable and editable, and playback reports unsupported when their selected rows cannot be queued on the active device.
- The mix refreshes when history changes. `homeSongRef` converts existing shelf tracks into validated references under the current catalog policy.
- Playlist creation, edits, and completed imports refresh the local lane and active local detail. Existing player queues, favorites, and history keep their storage ownership.
