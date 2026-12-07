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
| `song.getDetails` | `web6dot0` | `pids` (song ID or CSV song IDs) | — |
| `autocomplete.get` | `web6dot0` | `query` | **Ignores** `Cookie: L=` |
| `webradio.createEntityStation` | `android` | Creates station for queue/entity seed (`entity_type=queue`, JSON-array `entity_id`); returns `stationid` (`ctx=android` verified; no `Cookie: L=` proof) | Unverified (`ctx=android` without `L` cookie proof) |
| `webradio.getSong` | `android` | Fetches station tracks (`stationid`, `k`); song `play_count` is returned as a **numeric** value (`ctx=android` verified; no `Cookie: L=` proof) | Unverified (`ctx=android` without `L` cookie proof) |
| `webapi.getLaunchData` | `web6dot0` | Returns launch data including `promo:vx:data:76` mood/genre playlists; anonymous default (no `L` cookie) matches `hindi` | **Respects** `Cookie: L=` (`no cookie`, `hindi`, `tamil`, `hindi,tamil` verified) |
| `content.getTrending` | `web6dot0` | Requires a **single** `entity_language` parameter (with optional `entity_type`) | **Ignores** `Cookie: L=` (`hindi`, `tamil` verified) |
| `content.getBrowseModules` | `web6dot0` | Returns `browse_discover` channels with `sub_type` / `tags` | **Respects** `Cookie: L=` (`no cookie`, `hindi`, `tamil`, `hindi,tamil` verified) |
| `content.getCharts` | `web6dot0` | Returns charts data | **Respects** `Cookie: L=` (`no cookie`, `hindi`, `tamil`, `hindi,tamil` verified) |
| `content.getAlbums` | `web6dot0` | Verified live `api.php` operation | — |
| `content.getFeaturedPlaylists` | `web6dot0` | Verified live `api.php` operation | — |
| `webradio.getFeaturedStations` | `android` | Verified live `api.php` operation (`ctx=android` verified; no `Cookie: L=` proof) | Unverified (`ctx=android` without `L` cookie proof) |
| `playlist.getDetails` | `web6dot0` | Verified live `api.php` operation (`listid`, `p`, `n`) | — |
| `channel.getDetails` | `web6dot0` | Verified live `api.php` operation | — |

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

- **Empirically verified controls (paired live capture):** `no cookie` (anonymous default matching `hindi` on `webapi.getLaunchData`), `hindi`, `tamil`, and `hindi,tamil` (paired captures across `webapi.getLaunchData`, `content.getBrowseModules`, `content.getCharts`, `content.getTrending`, and `autocomplete.get`), plus `webradio.*` operations verified with `ctx=android` (without `Cookie: L=` proof).
- **Remaining 14 allowlisted languages (unverified by paired live capture until captured):** `english`, `punjabi`, `telugu`, `marathi`, `gujarati`, `bengali`, `kannada`, `bhojpuri`, `malayalam`, `urdu`, `haryanvi`, `rajasthani`, `odia`, and `assamese` are allowlisted in [`../core/client.mjs`](../core/client.mjs) (`SUPPORTED_LANGUAGES`) but remain **unverified by paired live capture** against upstream `api.php` until captured.
- **Single-language trending attribution & anonymous default:** Because `content.getTrending` requires a single `entity_language` per call and multi-language queries fan out per language, [`../core/routes.mjs`](../core/routes.mjs) routes anonymous `/api/trending` requests (no `language`/`languages` query parameter) through the captured no-cookie `webapi.getLaunchData` path (`new_trending`, `top_playlists`, `new_albums`), while parameterized `/api/trending?languages=...` calls `content.getTrending` per language with `entity_language` (falling back to `webapi.getLaunchData` only when all succeeded slices yield zero items), reports `requestedLanguages`, succeeded `languages`, `failedLanguages`, and `partial`, and [`../core/normalize.mjs`](../core/normalize.mjs) excludes items explicitly tagged with a contradicting language from a single-language `entity_language=X` slice.

## 3. Media Decryption (DES-ECB) & CDN (`aac.saavncdn.com`)

- **Ciphertext decryption (`encrypted_media_url`):**
  - Upstream song records provide `more_info.encrypted_media_url` as Base64-encoded ciphertext encrypted with **DES-ECB**, 8-byte UTF-8 key `38346591`, and PKCS#7 padding.
  - **Node 22 / OpenSSL 3 note:** OpenSSL 3 in Node 22 rejects `des-ecb` in the default cipher provider, so decryption requires a pure-JS DES-ECB implementation (see [`../core/des.mjs`](../core/des.mjs)).
- **CDN range & validator behavior (`aac.saavncdn.com`):**
  - `HEAD` requests to `aac.saavncdn.com` return HTTP `200`.
  - `GET` requests with a `Range` header return HTTP `206` with a **strong `ETag`** matching the `HEAD` `200` `ETag`.

## 4. Akamai Edge HTML Block vs `api.php`

- Headless requests to JioSaavn HTML pages can receive **Akamai Edge `403 Access Denied`** (`errors.edgesuite.net`), while direct requests to `https://www.jiosaavn.com/api.php` return **HTTP `200`**.
- Do not infer `api.php` failure from a headless HTML `403`, and never attempt to bypass Akamai blocks or replay challenge cookies. If browser-rendered evidence is required and headless navigation hits `403 Access Denied`, close the headless session and follow the manual visible DevTools path in [`playwright-cli-skill.md`](playwright-cli-skill.md#4-manual-visible-devtools-capture--offline-har-sanitization).
