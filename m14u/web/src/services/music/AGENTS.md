# Music gateway

- Read [client contracts](README.md#home-and-user-playlists) when changing catalog access, Home data, or playlist editing. Inject platform and storage dependencies at the app boundary.
- Follow the [provider strategies](../../../../../docs/MUSIC-GATEWAY-PLAN.md#provider-strategies) for discovery and recommendation changes. Share the JioSaavn provider adapter and metadata origin policy across primary and fallback catalog selections. Verify the Vite dev browser can resolve its same-origin playback sources.
- Validate and exhaust the source before one atomic append. Check provider-qualified membership against the latest playlist in that transaction. Preserve existing occurrence IDs and duplicate rows.
- Use supplied YouTube playlist covers when present and preserve the ordered four-slot contract for track-derived covers. Keep cover derivation free of network requests.
- Run `pnpm test:music`, lint, and typecheck. Follow the [project verification guide](../../../../AGENTS.md#verification) for changes to app entry points, provider adapters, or routes.
- Use [Home adoption](README.md#home-adoption) for lane and selection changes. Keep provider detail and cursor reads in the service and route ordered playback through the player store. For mood and genre fallbacks, follow [the category search limits and evidence rules](README.md#lane-behavior).
- Use the [saved library contract](README.md#saved-library) for sidebar membership and metadata. Keep membership local, notify after commit, and bound metadata hydration independently of saved collection size.
