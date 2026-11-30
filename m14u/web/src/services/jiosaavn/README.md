# JioSaavn client services

This folder holds the browser and guarded Android fallback modules for JioSaavn search, audio URL construction, discovery enrichment, queue refills, and YouTube outage fallback.

## Modules

- [`jiosaavn.ts`](jiosaavn.ts): Primary search and audio client (`searchJioSaavn` tries Vercel `VITE_JIOSAAVN_API_URL` first and fails over to Render `VITE_JIOSAAVN_FALLBACK_URL`; `jioSaavnAudioUrl` returns the primary Vercel `/api/audio/:id` URL and `jioSaavnFallbackAudioUrl` returns the Render `/api/audio/:id` fallback). All stay blocked on `isNative()` unless `{ allowNative: true }` is passed.
- [`saavnDiscovery.ts`](saavnDiscovery.ts): Shared artist/title normalization (`cleanArtistName`, `splitArtists`), parallel YouTube Music seed matching, up-next cross-matching, same-artist JioSaavn discovery for web search, and `recommendSaavnTracks` for queue refills (direct JioSaavn artist search first, falling back to Worker `/api/search` + `/api/up-next` + batched `searchJioSaavn` when fewer than 8 tracks match).
- [`saavnQueue.ts`](saavnQueue.ts): Queue-row-scoped web JioSaavn refill session (`startSaavnQueue`) calling `recommendSaavnTracks` ([`saavnDiscovery.ts`](saavnDiscovery.ts)) and deduplicating by track ID and normalized song identity.
- [`saavnFallback.ts`](saavnFallback.ts): `useSaavnFallbackStore` (F1 per-track strict matcher `findConfidentSaavnMatch` and F3 session circuit breaker / single-flight YouTube recovery probing) for Android resiliency.

## Related docs and callers

- Callers: [`catalog/search.ts`](../catalog/search.ts), [`catalog/policy.ts`](../catalog/policy.ts), [`catalogPlayback.ts`](../catalogPlayback.ts), [`homeDiscovery.ts`](../homeDiscovery.ts), [`getStreamData.ts`](../../lib/modules/getStreamData.ts), [`playerStore.ts`](../../stores/playerStore.ts), [`AndroidFallbackNotice.tsx`](../../components/player/AndroidFallbackNotice.tsx).
- Canonical docs: [JioSaavn guide](../../../../../docs/jiosaavn/README.md), [Architecture](../../../../../docs/ARCHITECTURE.md), and [Android guide](../../../../../docs/CAPACITOR.md).
