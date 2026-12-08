# JioSaavn Upstream Internals (Empirically Verified)

This document records **only** empirically verified JioSaavn `api.php` and CDN behavior observed during live probes. Treat any unverified endpoint, parameter, or language interaction as unconfirmed until captured.

## 1. Upstream API Base & Common Parameters

- **Endpoint:** `https://www.jiosaavn.com/api.php`
- **Default query parameters (`web6dot0`):**
  ```text
  _format=json&_marker=0&api_version=4&ctx=web6dot0
  ```
- **Context exception (`webradio.*`):** `webradio.*` operations require `ctx=android` instead of `ctx=web6dot0`.

## 2. Verified `api.php` Operations

| `__call` Operation | `ctx` | Verified Parameters & Payload Notes | `Cookie: L=` Behavior |
| --- | --- | --- | --- |
| `search.getResults` | `web6dot0` | `q` (query), `p` (1-indexed page), `n` (page size) | — |
| `song.getDetails` | `web6dot0` | `pids` (song ID or CSV song IDs); absent 8-char IDs return `{ modules: { ... } }` without `songs[]` | — |
| `autocomplete.get` | `web6dot0` | `query` | **Ignores** `Cookie: L=` |
| `webradio.createEntityStation` | `android` | Creates station for queue/entity seed (`entity_type=queue`, JSON-array `entity_id`); returns `stationid` (`ctx=android` verified; no `Cookie: L=` proof) | Unverified (`ctx=android` without `L` cookie proof) |
| `webradio.getSong` | `android` | Fetches station tracks (`stationid`, `k`); song `play_count` is returned as a **numeric** value (`ctx=android` verified from India/`bom1`; from Render `singapore`, returns `{ stationid, error: { msg: "No new song found for current radio." } }`, and some tracks such as `pyJaNwrF` also return that empty-radio object on `bom1` -> mapped to `404`) | Unverified (`ctx=android` without `L` cookie proof) |
| `webapi.getLaunchData` | `web6dot0` | Returns launch data including `promo:vx:data:76` mood/genre playlists; anonymous default (no `L` cookie) matches `hindi` | **Respects** `Cookie: L=` (`no cookie`, `hindi`, `tamil`, `hindi,tamil` verified) |
| `content.getTrending` | `web6dot0` | Requires a **single** `entity_language` parameter (with optional `entity_type`) | **Ignores** `Cookie: L=` (`hindi`, `tamil` verified) |
| `content.getBrowseModules` | `web6dot0` | Returns `browse_discover` channels with `sub_type` / `tags` | **Respects** `Cookie: L=` (`no cookie`, `hindi`, `tamil`, `hindi,tamil` verified) |
| `content.getCharts` | `web6dot0` | Returns charts data | **Respects** `Cookie: L=` (`no cookie`, `hindi`, `tamil`, `hindi,tamil` verified) |
| `content.getAlbums` | `web6dot0` | Verified live `api.php` operation | — |
| `content.getFeaturedPlaylists` | `web6dot0` | Verified live `api.php` operation | — |
| `webradio.getFeaturedStations` | `android` | Verified live `api.php` operation (`ctx=android` verified; no `Cookie: L=` proof) | Unverified (`ctx=android` without `L` cookie proof) |
| `playlist.getDetails` | `web6dot0` | Verified live `api.php` operation (`listid`, `p`, `n`) | — |
| `channel.getDetails` | `web6dot0` | Verified live `api.php` operation | — |

> **Verified in the deployed router:** [`core/client.mjs`](../core/client.mjs) and [`core/routes.mjs`](../core/routes.mjs) also wire `lyrics.getLyrics` (`ctx=web6dot0`) for `/api/songs/:id/lyrics`, passing `lyrics_id` when it is a safe ID and otherwise the requested song ID, including songs whose metadata reports `has_lyrics: 'false'`. Only the upstream `Something went wrong please try again` failure on a song without `has_lyrics: 'true'` maps to `404`, so false metadata does not skip the probe. Independent production testing at `a9259d2` confirmed lyrics for five previously false-negative Worker song IDs and `404` for both no-lyrics and missing-song controls. CI checks non-empty lyrics for `aRZbUYD7`.
>
> **Implemented in router, partial provenance:** podcast routes reuse the verified `content.getBrowseModules` operation (`top_shows.shows` for `/api/podcasts`) and `webapi.get` (`type=show` for `/api/podcasts/show`, `type=episode` for `/api/podcasts/episode`), deriving share tokens from `perma_url` and mapping `season not available` / empty episode lists to `404`. Vercel verification requires the `podcasts` capability and a non-empty `/api/podcasts/show?token=PjReFP-Sguk_&season=1&limit=2` episode list; independent production testing also covered the featured list, show and episode tokens, and invalid inputs. Fixtures for payload fields and token derivation are in [`../test/core.test.mjs`](../test/core.test.mjs).

### Per-Feature Browser Actions & Sanitized Response Provenance

| Feature | Browser / Client Action | Upstream `__call` + Request Provenance | Sanitized Response Shape & Provenance Basis |
| --- | --- | --- | --- |
| Home trending shelves | Initial page load / language change (`hindi`, `tamil`, no cookie) | Anonymous default: `webapi.getLaunchData` (no `L` cookie); Filtered: `content.getTrending` (`entity_language`, optional `entity_type`) | Verified directly against live `api.php` (`new_trending`, `top_playlists`, `new_albums`, song/playlist/album `id`, `title`, `type`, `language`); anonymous HTML navigation in headless Chromium hit Akamai Edge `403`. |
| Browse moods, genres, charts & featured playlists | Home Browse section / language toggle (`hindi`, `tamil`, `hindi,tamil`, no cookie) | `webapi.getLaunchData`, `content.getBrowseModules`, `content.getCharts` (`Cookie: L=`) | Verified directly against live `api.php`: `charts` array (`id`, `title`, `type`, `language`), `top_playlists`, `promo:vx:data:76` (`more_info.sub_type`, `tags`), `browse_discover` channels; HTML shell blocked by Akamai `403` in headless browser. |
| Playlist / album / artist click-through | Opening a browse card (`featuredPlaylists`, `charts`, `moods`, `genres`), album, or artist | `playlist.getDetails` (`listid`), `content.getAlbumDetails` (`albumid`), `artist.getArtistPageDetails` (`artistId`), `webapi.get` (`token`, `type`) | Verified directly against live `api.php` plus Render/Vercel adapter contracts; click-through track playback corroborates playlist `list[]` track IDs to `aac.saavncdn.com` metadata. |
| Song search & autocomplete | Typing query / submitting Search page | `search.getResults` (`q`, `p`, `n`), `autocomplete.get` (`query`) | Verified directly against live `api.php`: `results[]` with `id`, `title`, `more_info.encrypted_media_url`, `artistMap`, `duration`; `autocomplete.get` ignores `Cookie: L=`. |
| Queue / song suggestions | Playing seed song / Queue refill | `webradio.createEntityStation` (`ctx=android`, `entity_id`, `entity_type=queue`) -> `webradio.getSong` (`ctx=android`, `stationid`, `k`) | Verified directly against live `api.php` with `ctx=android` (`stationid`, numeric keyed slots `0..k` with `song`, numeric `play_count`; `Cookie: L=` unverified). |
| Audio lookup, streaming & seeking | Initial audio open & range seek (`Range` / `If-Range`) | `song.getDetails` (`pids`) -> DES-ECB (`38346591`) `encrypted_media_url` -> `https://aac.saavncdn.com/...` | Verified directly via `song.getDetails` + CDN `HEAD` `200` and `GET` `Range` `206` with matching strong `ETag`; live CDN paths, queries, tokens, and ciphertext remain redacted in reports. |

### Language Control Verification Scope

- **Empirically verified controls & regional languages (all 16 allowlisted languages probed live against `https://www.jiosaavn.com/api.php`):**
  - **Core controls (`no cookie`, `hindi`, `tamil`, `hindi,tamil`):** Paired live probes across `webapi.getLaunchData`, `content.getBrowseModules`, `content.getCharts`, `content.getTrending`, and `autocomplete.get`, plus `webradio.*` operations verified with `ctx=android` (without `Cookie: L=` proof).
  - **13 additional verified distinct languages (`english`, `punjabi`, `telugu`, `marathi`, `gujarati`, `bengali`, `kannada`, `bhojpuri`, `malayalam`, `haryanvi`, `rajasthani`, `odia`, `assamese`):** Live `content.getTrending` (`entity_language=<lang>`) returned **23–24 items** (`19–20` explicitly tagged with the requested language, **0/24** ID overlap vs `hindi`). Live Browse (`Cookie: L=<lang>`) returned distinct regional `top_playlists` and regional `charts` across all 13 (note: `gujarati`, `bengali`, `rajasthani`, `odia`, and `assamese` returned `0` `promo:vx:data:76` items, and `haryanvi`/`rajasthani`/`odia` mixed in some shared decade chart IDs re-tagged by upstream).
  - **Urdu upstream fallback behavior (`urdu`):** Live untyped `content.getTrending` (`entity_language=urdu`, without `entity_type`) and `Cookie: L=urdu` Browse calls (`webapi.getLaunchData`, `content.getBrowseModules`, `content.getCharts`) fall back **100% to `hindi`/no-cookie** on JioSaavn's servers (`24/24` trending IDs match `hindi` with `20` `hindi`-tagged song/album items and `4` untagged playlists; `9/9` charts and `24/24` featured playlists match `hindi`). On untyped `/api/trending?language=urdu`, [`../core/normalize.mjs`](../core/normalize.mjs) filters out the contradicting `hindi`-tagged items (leaving `songs: []` and only untagged playlists, or returning `502` via [`../core/routes.mjs`](../core/routes.mjs) when all upstream items carry contradicting language tags). By contrast, a live probe of typed `content.getTrending` (`entity_language=urdu&entity_type=song`) returned `24/24` `urdu`-tagged `song` items cleanly. Because Web Home discovery in [`../../web/src/services/homeDiscovery.ts`](../../web/src/services/homeDiscovery.ts) (`getJioSaavnGlobalTop`, `getJioSaavnShelves`, and `getJioSaavnLanguagePicks`) passes `type: 'songs'` (`entity_type=song`) to `/api/trending`, `urdu` Home song shelves receive `urdu`-tagged trending songs directly without Hindi leakage, falling back to search (`urdu top songs`) only if typed `/api/trending` returns empty or is unavailable.
- **Observed live upstream transport & Browse schema quirks:**
  - `song.getDetails` returns `{ modules: { ... } }` (a plain-object metadata envelope with keys such as `reco`, `currentlyTrending`, `songsBysameArtists`, `songsBysameActors`, `artists`) and **omits `songs[]`** when probed with a single absent 8-char ID (e.g. `pids=00000000`). [`../core/routes.mjs`](../core/routes.mjs) accepts this known `{ modules }` envelope in `isValidSongDetailsPayload` so `resolveSongFromLookup` yields `null` and `/api/songs/:id`, `/api/audio/:id`, and `/api/songs?ids=` map absent IDs to HTTP `404` while still rejecting arbitrary drift shapes (`{ unexpected: [] }`, `{ songs: [{}] }`) with `502`.
  - `content.getTrending`, `content.getBrowseModules`, `content.getCharts`, and `channel.getDetails` return **HTTP `200` with `Content-Type: text/html; charset=UTF-8`** containing valid JSON bodies; [`../core/client.mjs`](../core/client.mjs) validates JSON vs HTML challenges on `200` responses instead of rejecting all `200 text/html` headers, while keeping immediate challenge aborts on non-`200` `text/html` error responses.
  - `content.getBrowseModules` returns `radio: { featured_stations: [...] }` (a plain object) and `webapi.getLaunchData` includes empty-`id` items inside `radio` for `english`, `telugu`, `marathi`, `kannada`, and `malayalam`; [`../core/normalize.mjs`](../core/normalize.mjs) excludes unused `radio` from strict `BROWSE_MODULE_KEYS` array validation.
  - Live `browse_discover` channels carry category playlists inside `channel.getDetails?channel_id=<id>` (`top_playlists`), so [`../core/routes.mjs`](../core/routes.mjs) enriches mood/genre modules via bounded `channel.getDetails` lookups when embedded/`promo:vx:data:76` items are empty.
  - `webradio.getSong` returns HTTP `200` `{ stationid, error: { msg: "No new song found for current radio." } }` when a seed has no radio queue (observed both on Render `singapore` across Indian/English tracks and on `bom1` for `pyJaNwrF`); [`../core/routes.mjs`](../core/routes.mjs) maps that specific message to HTTP `404` (`no suggestions found for the given song`), and omits `'suggestions'` from default `BASE_RENDER_CAPABILITIES` so Render does not advertise a route that fails from Singapore. Live probes of `reco.getreco` (`pid` alone and `pid` + `language`) returned `200 []` anonymously.
- **Single-language trending attribution & anonymous default:** Because `content.getTrending` requires a single `entity_language` per call and multi-language queries fan out per language, [`../core/routes.mjs`](../core/routes.mjs) routes anonymous `/api/trending` requests (no `language`/`languages` query parameter) through the captured no-cookie `webapi.getLaunchData` path (`new_trending`, `top_playlists`, `new_albums`), while parameterized `/api/trending?languages=...` calls `content.getTrending` per language with `entity_language` (falling back to `webapi.getLaunchData` only when all succeeded slices yield zero items), reports `requestedLanguages`, succeeded `languages`, `failedLanguages`, and `partial`, and [`../core/normalize.mjs`](../core/normalize.mjs) excludes items explicitly tagged with a contradicting language from a single-language `entity_language=X` slice.

## 3. Media Decryption (DES-ECB) & CDN (`aac.saavncdn.com`)

- **Ciphertext decryption (`encrypted_media_url`):**
  - Upstream song records provide `more_info.encrypted_media_url` as Base64-encoded ciphertext encrypted with **DES-ECB**, 8-byte UTF-8 key `38346591`, and PKCS#7 padding.
  - **Node 22 / OpenSSL 3 note:** OpenSSL 3 in Node 22 rejects `des-ecb` in the default cipher provider, so decryption requires a pure-JS DES-ECB implementation (see [`../core/des.mjs`](../core/des.mjs)).
- **CDN range & validator behavior (`aac.saavncdn.com`):**
  - `HEAD` requests to `aac.saavncdn.com` return HTTP `200`.
  - `GET` requests with a valid `Range` return HTTP `206` with a **strong `ETag`** matching the `HEAD` / initial `GET` `200` `ETag`.
  - Unsatisfiable `Range` or mismatched `If-Range` behavior varies by `aac.saavncdn.com` CDN backend: Azure-backed paths return `200` full representation or `416` with `Content-Range`, while other CDN PoPs return `416` (`audio/mp4`, `Content-Length: 0` with `Content-Range` omitted) or `206` with the matching strong `ETag`. [`../web.mjs`](../web.mjs) and [`../../scripts/ci/verify-live.mjs`](../../scripts/ci/verify-live.mjs) accept both upstream behaviors cleanly.

## 4. Akamai Edge HTML Block vs `api.php`

- Headless requests to JioSaavn HTML pages can receive **Akamai Edge `403 Access Denied`** (`errors.edgesuite.net`), while direct requests to `https://www.jiosaavn.com/api.php` return **HTTP `200`**.
- Do not infer `api.php` failure from a headless HTML `403`, and never attempt to bypass Akamai blocks or replay challenge cookies. If browser-rendered evidence is required and headless navigation hits `403 Access Denied`, close the headless session and follow the manual visible DevTools path in [`playwright-cli-skill.md`](playwright-cli-skill.md#4-manual-visible-devtools-capture--offline-har-sanitization).
