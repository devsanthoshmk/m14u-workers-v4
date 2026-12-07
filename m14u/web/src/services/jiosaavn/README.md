# JioSaavn client services

This folder holds the browser and guarded Android fallback modules for JioSaavn search, audio URL construction, discovery enrichment, queue refills, and YouTube outage fallback.

## Modules

- [`jiosaavn.ts`](jiosaavn.ts): Primary search, discovery, capability check, and audio client. `searchJioSaavn` requests `format=normalized` and tries Vercel (`VITE_JIOSAAVN_API_URL`) first, failing over to Render (`VITE_JIOSAAVN_FALLBACK_URL`); `jioSaavnAudioUrl` returns Vercel `/api/audio/:id` and `jioSaavnFallbackAudioUrl` returns Render `/api/audio/:id`. `getJioSaavnVersion` queries `GET /api/version` (60s TTL cache per origin) under a shared 4.5s `DISCOVERY_SLICE_MS` budget so `getJioSaavnTrending` (`/api/trending`), `getJioSaavnBrowse` (`/api/browse`), and `getJioSaavnSuggestions` (`/api/songs/:id/suggestions`) only hit origins advertising the corresponding capability (failing over across origins, evicting stale capability cache on route-level `404`s, and skipping discovery on legacy `404` builds). Unfiltered `getJioSaavnBrowse` requires non-empty `charts`, `featuredPlaylists`, `moods` items, and `genres` items (while `type`-filtered browse validates the requested category). HTML-entity decoding runs only when `meta.entitiesDecoded !== true` to support mixed legacy/unified origins cleanly, and all 16 `JIOSAAVN_DISCOVERY_LANGUAGES` are preserved. All exports stay blocked on `isNative()` unless `{ allowNative: true }` is passed.
- [`saavnDiscovery.ts`](saavnDiscovery.ts): Shared artist/title normalization (`cleanArtistName`, `splitArtists`), parallel YouTube Music seed matching, up-next cross-matching, same-artist JioSaavn discovery for web search, and `recommendSaavnTracks` for queue refills (trying `getJioSaavnSuggestions` first, then direct JioSaavn artist search, and falling back to Worker `/api/search` + `/api/up-next` + batched `searchJioSaavn` when fewer than 8 tracks match).
- [`saavnQueue.ts`](saavnQueue.ts): Queue-row-scoped web JioSaavn refill session (`startSaavnQueue`) calling `recommendSaavnTracks` ([`saavnDiscovery.ts`](saavnDiscovery.ts)) and deduplicating by track ID and normalized song identity.
- [`saavnFallback.ts`](saavnFallback.ts): `useSaavnFallbackStore` (F1 per-track strict matcher `findConfidentSaavnMatch` and F3 session circuit breaker / single-flight YouTube recovery probing) for Android resiliency.

## Home discovery rollout

Verify the discovery release on both production origins before building Pages with `VITE_JIOSAAVN_DISCOVERY=true`, `VITE_JIOSAAVN_VERCEL_COMMIT`, and `VITE_JIOSAAVN_RENDER_COMMIT`. See [Setup](../../../../../docs/SETUP.md#unified-jiosaavn-service--rollout-gate-jiosaavn_migration_mode).

Home uses search-based shelves and picks until the bundle carries approval for two distinct origins. After approval, each origin's `/api/version` must match its pinned commit, expected mode (`redirect` for Vercel, `relay` for Render), contract version 1, and all three discovery capabilities. For trending, browse, and For You suggestions, Home tries eligible Vercel first, then eligible Render within the same 4.5s slice. A rollback can leave one eligible origin. If both fail, shelves and For You use search-based picks, and Browse stays unavailable. Queue recommendations independently check the suggestions capability and retain their existing fallbacks.

## Live loopback verification

Run `pnpm test:live` (`node --test scripts/saavn-live.integration.mjs` via [`../../../../scripts/saavn-live.integration.mjs`](../../../../scripts/saavn-live.integration.mjs)) from `m14u/` to verify [`jiosaavn.ts`](jiosaavn.ts), [`saavnDiscovery.ts`](saavnDiscovery.ts), and [`../homeDiscovery.ts`](../homeDiscovery.ts) through a Vite SSR loader against ephemeral loopback Render and Vercel listeners backed by real `https://www.jiosaavn.com/api.php` and `https://aac.saavncdn.com` (zero mocks, no UI dev server or deploy tokens required). This networked suite stays separate from offline `pnpm test` and `pnpm test:ui`; see [`scripts/README.md`](../../../../scripts/README.md).

## Related docs and callers

- Callers: [`catalog/search.ts`](../catalog/search.ts), [`catalog/policy.ts`](../catalog/policy.ts), [`catalogPlayback.ts`](../catalogPlayback.ts), [`homeDiscovery.ts`](../homeDiscovery.ts), [`getStreamData.ts`](../../lib/modules/getStreamData.ts), [`playerStore.ts`](../../stores/playerStore.ts), [`AndroidFallbackNotice.tsx`](../../components/player/AndroidFallbackNotice.tsx).
- Canonical docs: [JioSaavn guide](../../../../../docs/jiosaavn/README.md), [Architecture](../../../../../docs/ARCHITECTURE.md), and [Android guide](../../../../../docs/CAPACITOR.md).
