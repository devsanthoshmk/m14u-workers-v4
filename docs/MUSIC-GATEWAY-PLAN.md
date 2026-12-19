# Unified Music Gateway adoption plan

[Current ownership](MUSIC-GATEWAY.md#client-ownership) records what runs today. This plan records the adoption scope, provider behavior, and the workflow for future catalog features. The Music Gateway is the typed API for consumers. Capability routing inside the gateway selects a provider and a method for the requested outcome. Provider adapters implement the HTTP and normalization contracts.

## Consumer contract

Home, Explore, sidebar, and console callers express intent with typed operations such as `discoverSongs({ mood: 'sad', languages: ['ta', 'en'] })`. Capture the catalog policy at operation start. Expose normalized rows, source and completeness information, opaque continuations, and typed errors. Treat usable results with failed branches as partial, completed searches with zero rows as empty, and operations without an available implementation as unsupported. Report transient failure when every viable branch fails. Use one cancellation signal and deadline across all branches.

Collections keep their original provider references. Continue with the original provider, origin, strategy, query, filters, and locale. A restart can select a new eligible route. Deduplicate discovery rows by provider and song ID, and preserve ordered occurrences for playlists. Return actual navigable playlist references from playlist operations. History-based mixes have their own local result type.

## Provider strategies

| Operation | JioSaavn | YouTube | Open Audio |
| --- | --- | --- | --- |
| Mood, genre, and language songs | Use matching browse categories and bounded playlist track reads, then fill from intent-based song search when the direct feed is absent or sparse. | Use intent-based song search, with a query per requested language. | Adapt existing Open Audio song search and keep each recording's source and playability metadata. |
| Mood, genre, and featured collections | Use gated browse groups, then typed playlist, album, and song search for missing mood or genre groups. | Search playlists, albums, and songs for mood and genre groups. Use category and language evidence to filter results. | Use existing featured recordings for the song feed. Return unsupported for remote collection operations under the current contract. |
| Charts and general picks | Use the chart feed for charts and trending for Quick picks. Supplement sparse picks with bounded chart-track reads or language search. | Use the implemented chart browse route for official video chart playlists. Use language search for general picks. | Use featured discovery for general picks. Chart operations return unsupported. |
| Seeded recommendations | Try provider song suggestions for a valid seed, then search by artist or title. | Try Up next only for a valid YouTube seed. When it is empty, fails within the request budget, or lacks usable rows, search by seed artist, then title if artist is unavailable. | Try existing related recordings for supported seeds, then bounded tag, artist, or title search. |
| Unseeded recommendations | Retain the current Home For You inputs and ranking, with language-based picks as the general discovery path. | Use listening languages for general picks when there is no usable seed metadata. | Use the existing featured-recording feed. |
| Explore search and suggestions | Reuse search, suggestions, and nonblocking enrichment under the current catalog policy. | Reuse search, suggestions, locale, and opaque continuations. | Normalize existing song search and suggestions. Report unsupported for entity kinds without navigable results. |
| Entity details and tracks | Use the original ID, album snapshot, or playlist or artist continuation. Retry eligible initial metadata requests on the configured origin chain. | Use song lookup, album snapshot, paged playlists, and artist songs, preserving incomplete snapshots and unknown fields. | Use a recording lookup where supported, otherwise render saved display metadata for local rows. |
| Legacy channel and gallery | Preserve supported operations and legacy payloads. | Wrap existing catalog endpoints behind typed operations, retaining list store and console compatibility. | Report unsupported for unavailable channel and gallery contracts. |
| Lyrics | Use LRCLIB exact lookup and validated search candidates, then provider plain lyrics when no synced or instrumental result is available. | Use LRCLIB with recording metadata and reject ambiguous covers or remixes. | Use the same LRCLIB strategy with sufficient recording metadata. |
| Local library, imports, and mixes | Use the shared local repository. Import only after complete traversal of the original source. | Use the same repository with YouTube's completeness and cursor contract. | Support normalized recordings for local playlists and mixes after adding Open Audio references. Remote collection imports require a traversable source. |

For multilingual search, start with up to three distinct languages, two concurrent requests, and four search queries within the shared deadline. Try per-language terms such as `sad Tamil songs` and `sad English songs`. Use a combined query only within that budget. Merge successful languages in deterministic preference order, allowing each a share of the first page. Search queries provide candidates and provenance. Verified track-level mood and language require supporting metadata.

Both primary web JioSaavn and temporary Android JioSaavn must use the same gateway provider adapter and origin policy for the same request. Reuse normalization and query strategies. Android selection supplies eligibility and recovery state at composition. Use the same approach for recommendations. Validate the seed reference and required metadata, exclude the seed from results, and apply the existing language ranking. Unseeded requests go directly to general discovery.

### YouTube chart implementation

The pinned `youtubei.js` 16.0.1 exposes `music.getExplore()` and a generic browse action. Use a request-local client with the `YTMUSIC` client selector (`WEB_REMIX` upstream), browse ID `FEmusic_charts`, and the requested country in `formData.selectedValues` (`ZZ` for Global). An anonymous probe through the pinned library for India returned video chart and language playlists as `VL` references, plus a separate Top artists shelf. Direct ranked song responses need separate evidence. Preserve a playlist's title, region, and reference, and use the existing playlist traversal for supported IDs. Verify missing and unfamiliar renderers, invalid regions, region isolation in caches and cursors, and official source provenance. The local Worker returned two playlists for Global and ten for India in a live read-only check. Opening the first playlist through the existing paged route returned 100 and 20 rows respectively. The charts route returns whole playlist references in one response. [Upstream chart protocol reference](https://github.com/sigma67/ytmusicapi/blob/main/ytmusicapi/mixins/charts.py)

## Android routing and recording links

1. **Origin retry.** Retry eligible initial metadata failures on another configured origin of the same provider within the operation deadline. Preserve continuation affinity and rate-limit information.
2. **Capability fallback.** Try another method on the same provider when a feature is unavailable or results are sparse. Keep metadata errors and capability outcomes out of the playback circuit breaker.
3. **Track fallback.** Keep the existing player and bridge as playback owners. For one eligible YouTube row failure, resolve a confident JioSaavn alternate using the same provider adapter, then let the current playback path attempt it. Carry the original row ID and catalog preference through the attempt. Ambiguity or an unavailable alternate leaves the original playback failure available for retry.
4. **Session routing.** Preserve the existing Android opt-in/out policy, including three distinct eligible YouTube playback failures in five minutes and evidence that JioSaavn is reachable. New catalog operations use the JioSaavn adapter while the circuit is open. Keep the transition in session state. Exclude repeated track failures, offline failures, and cancellations from the threshold.
5. **Recovery.** Reuse the single-flight probe, three-, six-, and ten-minute backoff, and manual retry. A successful probe restores YouTube for new operations. Playback already underway continues in its current queue slot. Catalog switches and route changes cancel stale UI work.

The first recording link implementation uses the existing versioned library snapshot. A link pairs the saved song's original provider reference with a verified alternate and stores normalized alternate metadata and the playback verification timestamp. Future match strategies can retain their match method and evidence explicitly. Prefer reliable recording IDs when both sources expose them. Otherwise require a conservative unique match and test version tags, artist overlap, and duration. F1 currently matches title, version, artist, and duration without external ISRC enrichment.

Learn a link after the alternate successfully plays through the existing policy and only while the owning playback attempt is current. Use a fresh verified link on the next eligible failure, and resume candidate search when the link expires or fails the matcher. When the mapped alternate reports a native error, check its song details through the same JioSaavn adapter. A typed `not-found` removes the exact stored verification, preserving a concurrent replacement. Transient errors leave the link eligible for future revalidation. Store link updates atomically. Older library data opens with an empty link set, preserving original references and occurrences. Store stable references, evidence, and verification state. Stream URLs and outage state belong to runtime playback.

Review changes to player or native-service ownership against the [implemented platform boundaries](PLATFORM-BOUNDARY-PLAN.md#implemented-boundaries).

## Implementation order

1. Confirm provider capabilities, define the typed operation contracts and budgets, and record evidence for each supported route. Include each caller and legacy compatibility entry point.
2. Implement and verify shared routing and discovery through the application composition. Add Open Audio normalization using its existing backend, with the original source ID retained.
3. Migrate all Home song discovery and recommendation paths, then Explore search and suggestions, legacy details, and lyrics. Keep sidebar and console on the same composition. Move existing routes only when their payload and behavior checks pass.
4. Add recording links and wire the approved fallback handoff. Verify data created before the change and exercise Android recovery on a supported device.
5. Update current ownership and close the audit finding when the documented metadata callers and fallback contracts have passed their acceptance checks.

## Verification by operation

Prefer production gateway, app policy, provider adapter, and store code with loopback HTTP fixtures or injected low-level transport, clock, and native edges. Let real decision code observe valid payloads, timeouts, HTTP errors, invalid bodies, and aborted connections. Assert which destination received each request and which results or state were committed.

| Area | Required scenarios |
| --- | --- |
| Mood, language, genre, and featured | Valid direct feed, sparse feed, unavailable feed, fallback query spelling and cap, duplicate tracks, one timed-out language, shared deadline, unsupported collection kind, and warm Home reveal. |
| Charts and recommendations | Validate chart provenance and route schema using a captured provider-shaped response. Exercise empty or sparse inputs and confirm the documented source order. Return malformed Up next payloads and test a foreign seed, no seed, cancellation, seed exclusion, and ranking. |
| Explore, lists, and details | Cover search enrichment without blocking, independent suggestions, stale requests after navigation, legacy list payload parity, and console/UI ownership. Force primary-origin failure and verify origin retry for initial pages and original-origin affinity for continuations. |
| Lyrics | Exercise exact and search matches, inaccurate versions, instrumental and empty results, JioSaavn plain fallback, and a late response after track change. |
| Android and provider recovery | Fail YouTube at the resolver boundary while JioSaavn is healthy. Check one-row fallback and the next catalog request destination. Fail three eligible distinct rows, then vary duplicate IDs, offline, cancellation, opt-out, and alternate failure. Advance the clock through probe backoff and verify actual routing after recovery and active queue continuity. |
| Saved references, links, and imports | Reopen pre-change storage and check duplicate and ordered occurrences. Test wrong versions, ambiguous matches, stale links, concurrent writes, playback success before persistence, and typed not-found invalidation versus transient failure. Fail a late import page and assert zero committed additions. |
| Runtime integration | Exercise affected Home and Explore actions in the UI and native continuity on supported APKs when playback handoff changes. Run the applicable project commands and keep JioSaavn upstream verification separate from offline suites. |

Follow the [project verification guide](../m14u/AGENTS.md#verification) for commands and the [JioSaavn runbook](../m14u/jiosaavn/docs/REPAIR.md) for upstream or origin incidents.

### Local adoption verification

- The full offline `pnpm test` suite, including Gradle unit tests, passed alongside lint, typecheck, the web build, and local JioSaavn diagnostics.
- The full JioSaavn live suite passed 8 of 8 on rerun, including the release smoke and typed Home browse. The initial run reported Home browse unavailable. The focused retry and full rerun both passed within the existing discovery budget.
- Chromium at 390 and 1440 CSS pixels showed no document-width overflow. A local playlist created on Home survived reload and opened from the desktop sidebar.
- The Android 13 Waydroid debug build used a 392 × 872 CSS-pixel WebView and the local development origin. From Home, opening the Global daily YouTube chart loaded 100 rows. Play all preserved the first three tracks in source order. The Android media session paused, resumed, and advanced to the second track from the background. Import added 100 rows to the selected local playlist and View playlist opened that destination. A track played from the imported playlist and resumed after a seek to 30 seconds.
- The Moto G45 on Android 15 used the local debug origin and ABI 2 with the compatibility YouTube resolver. The Home chart played in queue order and auto-advanced from Dilruba Dilnasheen to Dai Dai with the screen off.
- On the Moto G45, injecting failure events into the session circuit opened fallback on the third distinct YouTube ID. A duplicate did not count. Live search returned JioSaavn results during fallback. Manual retry passed the live YouTube probe and restored YouTube search without changing the active native queue ID.
- On the Moto G45, playback with a deliberately unavailable YouTube ID triggered a resolver error. The native service played the matching JioSaavn alternate while preserving the original row ID. The verified link was present after native playback started. The debug APK did not advertise the headless YouTube resolver.

## Adding a retrieval route or Explore action

1. Define the typed user intent, eligible providers, exact fallback order, bounds, result provenance, and empty, partial, and error behavior before wiring consumers. Extend the existing operation when its contract covers the feature.
2. Put upstream URL construction, payload parsing, and transport behavior in provider adapters or service routes. Keep provider and platform selection in app composition. UI and stores call the typed contract and own interaction state. For a new action, update the console command, help, and reference under the [project console rules](../m14u/AGENTS.md#console-testing).
3. For delegated work, give each implementer the owning files, this contract, preservation requirements, and observable acceptance cases. Ask the verification agent to exercise the normal entry point with failures injected below the routing code. Capture which scenarios passed and which require device or live evidence.
4. Update the current ownership map, applicable READMEs, provider route reference, and agent pointers in the same change. Link shared rules from scoped guides and check each changed internal link and anchor.
