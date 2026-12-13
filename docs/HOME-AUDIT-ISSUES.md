# Home and music gateway audit issues

Audit date: 2026-12-10. Source snapshot: `188aa4e` (clean checkout at review).

This is an issue register for a person or agent to work through individually. It is not an implementation prompt or authorization for a broad rewrite. Status includes later findings where recorded. Check current source before starting an item.

## Scope and evidence

The audit compared the complete message histories of these sessions with the repository source and workflows:

- [Home Page Design and Implementation](t3-thread://v2/502ecbd9-4214-4a68-8b85-2da11e880fea/ffa95940-b0e3-49d5-a195-539bacfb8698)
- [Music UI Backend API Readiness](t3-thread://v2/502ecbd9-4214-4a68-8b85-2da11e880fea/89e59e86-cb9f-4dee-999b-eb23d3cfd58a)
- [Backend Tests and Deployment Reliability](t3-thread://v2/502ecbd9-4214-4a68-8b85-2da11e880fea/cccaa31d-2209-4aa0-976d-28757abd53cd)

The audit reran `pnpm test:music`, `pnpm test:ui`, `pnpm test:deploy`, `pnpm lint`, and `pnpm typecheck` successfully. Historical browser, live upstream, deployment, and reviewer-score claims came from those sessions; the audit did not independently repeat production or Android verification. Passing checks do not close the gaps below.

## A. Test and release enforcement

### 1. Music gateway tests are missing from CI gates

**Status:** Commit `4d99dda` added the offline music gate to all three workflows. GitHub Actions logged 44 passing music tests in [deployment validation at `67dbba7`](https://github.com/devsanthoshmk/m14u-workers-v4/actions/runs/49056814071) and the [debug APK build at `2291bd0`](https://github.com/devsanthoshmk/m14u-workers-v4/actions/runs/49054534470). The deployment run failed later in the Render job. As of 2026-12-13, the [latest visible dependency-sync run](https://github.com/devsanthoshmk/m14u-workers-v4/actions/runs/46455189720) used `ffd099c`, which predates the gate. Hosted sync verification still needs a run containing `4d99dda` with a log showing `pnpm test:music` in **Run deterministic checks and build**. Scheduled runs with no dependency update take the resolver-only path.

**Original finding:** At the audited snapshot, `pnpm test` included `test:music` and the three workflows omitted it from their individual suite lists. Gateway regressions could pass validation.

**Locate:** [package scripts](../m14u/package.json), [deployment workflow](../.github/workflows/deploy.yml), [APK workflow](../.github/workflows/build-apk.yml), [dependency-sync workflow](../.github/workflows/youtubei-sync.yml), [gateway verification requirements](MUSIC-GATEWAY.md#verification-and-adoption).

**Done when:** Relevant workflow validation jobs run the music suite, a failure blocks the dependent release/build, and workflow documentation and verification reflect the change. Preserve the offline/live separation; adding this suite does not require network access.

### 2. Live release coverage does not cover the full provider and Home feature surface

**Status:** The [opt-in live YouTube probe](../m14u/scripts/README.md#live-youtube-release-probe) and [release evidence policy](MUSIC-GATEWAY.md#verification-and-adoption) cover changed operations. Record unavailable evidence with the affected release.

**Problem:** The required pre-deployment live smoke exercises JioSaavn search and playable CDN ranges. It does not establish live YouTube search/playlist continuation, all Home collection lanes, or Android playback. Earlier live YouTube probes were reported as manual checks, not a durable required release gate.

**Locate:** [live suite](../m14u/scripts/saavn-live.integration.mjs), [deployment workflow](../.github/workflows/deploy.yml), [gateway verification notes](MUSIC-GATEWAY.md#implementation-verification-2026-12-09), [YouTube fixture integration](../m14u/scripts/music-playlist.test.mjs).

**Done when:** A documented coverage map states what is tested offline, live before deployment, after deployment, and on a device. Critical uncovered provider flows have a repeatable verification path and a justified blocking/manual policy. Do not make every upstream browse variant a mandatory flaky gate or describe fixture traffic as live upstream verification.

### 3. UI regression checks do not enforce the browser behavior claimed

**Status:** Closed. The [offline Chromium suite](../m14u/scripts/home-browser.test.mjs) covers sparse and full Quick picks, multilingual title wrapping, both themes, phone and desktop overflow, provider artwork, paged imports into the selected local playlist, saved-item navigation after reload, and keyboard sidebar resizing. Run it with `pnpm test:browser` or as part of local `pnpm test`.

**Problem:** Many UI checks use server-rendered markup, simulated services, and CSS-class assertions. These are useful but do not prove readable titles, actual element geometry, event behavior, persistent browser storage, or responsive overflow. Reported browser checks were performed during the session; that does not make them a persistent automated gate. The reported 144 responsive cases should not be assumed to mean 144 committed browser tests.

**Locate:** [UI regressions](../m14u/scripts/ui-regressions.test.mjs), [Quick picks layout](../m14u/web/src/pages/quickPicksLayout.ts), [Home page](../m14u/web/src/pages/HomePage.tsx), [collection sheet](../m14u/web/src/components/home/HomeCollectionSheet.tsx).

**Done when:** Critical browser interactions have repeatable checks covering sparse/full results, long and multilingual titles, provider placeholder artwork, both themes, mobile/desktop overflow, correct import destination, saved-item navigation, and panel resize behavior. Keep useful unit tests; add browser coverage where DOM layout or interaction is the actual requirement.

### 4. Android playback through the adopted collection flows is unverified

**Status:** Waydroid and a physical Moto G45 passed collection playback. The phone passed screen-off advance, per-track failover playback, and session fallback and recovery. That debug APK used the compatibility resolver. See [the adoption verification record](MUSIC-GATEWAY-PLAN.md#local-adoption-verification).

**Problem:** The session repeatedly disclosed that Android device playback was unverified. Browser tests and TypeScript checks cannot validate the native bridge, background service, or device catalog transitions.

**Locate:** [Android guide](CAPACITOR.md), [Android subsystem](../m14u/android/README.md), [Home playback boundary](../m14u/web/src/services/music/homeCollections.ts), [application adapters](../m14u/web/src/services/music/appAdapters.ts).

**Done when:** Device evidence records build/device details and results for collection playback, queue ordering, background controls, supported catalog/fallback transitions, and unavailable mixed-provider selections. Record failures honestly; do not infer device success from a browser run.

## B. Data ownership and user-visible correctness

### 5. Unified client entry-point adoption is incomplete

**Status:** Client migration implemented. See [client ownership](MUSIC-GATEWAY.md#client-ownership) for the call paths and the [unified Music Gateway plan](MUSIC-GATEWAY-PLAN.md) for capability and verification details. **Priority:** Medium.

**Original finding:** Home and the sidebar used the collection gateway while song discovery and legacy lists owned separate entry points. The app now uses the gateway facade for these paths, Explore, and lyrics. The player store and Android service own playback.

**Locate:** [gateway boundaries](MUSIC-GATEWAY.md#boundaries), [Home services](../m14u/web/src/services/music/homeCollections.ts), [Home discovery](../m14u/web/src/services/homeDiscovery.ts), [application composition](../m14u/web/src/services/music/appCollections.ts), [platform migration proposal](PLATFORM-BOUNDARY-PLAN.md).

**Done when:** The documented metadata consumers use the application gateway and pass the plan’s per-operation checks. Review any changes to player or native-service ownership under the [platform migration approval rule](PLATFORM-BOUNDARY-PLAN.md).

### 6. An open deleted local playlist may retain stale details

**Status:** Deferred until a supported deletion action exists. Repository review found a low-level `removeCollection` method with no application callers. The Home editor and console can remove track occurrences from a playlist. Revisit selection behavior when exposing whole-playlist deletion.

**Problem:** The local-selection refresh effect searches the refreshed playlist list. When the selected playlist is absent, it returns the previous selection. If deletion occurs while its details are open, stale tracks and actions may remain visible.

**Locate:** [useHomeCollections](../m14u/web/src/hooks/useHomeCollections.ts), specifically the effect keyed by `sections.userPlaylists` and the expression `playlist ? resolvedSelection(...) : previous`; [collection sheet](../m14u/web/src/components/home/HomeCollectionSheet.tsx).

**Reproduce:** Open a local playlist, remove it through a supported mutation path while the detail selection remains mounted, and observe the sheet after the library notification/refetch. Confirm which UI or console path permits this before declaring a defect.

**Done when:** Reproduction establishes the behavior. If affected, deletion closes the selection or shows an explicit unavailable state, with a focused behavioral regression check. If already prevented elsewhere, record that evidence and close without speculative code changes.

### 7. Home capability and content limits need explicit product acceptance

**Status:** Capability matrix and factual label corrections implemented. The production website and Android YouTube route passed the smoke checks recorded below. Product acceptance and a WebView check of the JioSaavn fallback remain pending. **Priority:** Medium.

**Problem:** The audit found that the shelf labeled “Your Mixes” derived one mix from local history. Artist and album shelves use catalog search. Chart, mood, and genre coverage depends on the active catalog and platform. Broad statements such as “all sections work” can conceal these limits.

**Locate:** [homeCollections](../m14u/web/src/services/music/homeCollections.ts), especially `generateHomeMixes`, `searchLane`, and `loadHomeBrowseSections`; [appCollections](../m14u/web/src/services/music/appCollections.ts), especially `getHomeBrowseCollections`; [Home rendering](../m14u/web/src/pages/HomePage.tsx).

**Done when:** The supported behavior and empty/unsupported states are documented and checked for each platform. Labels accurately describe the data. Expand capability only if required; this issue does not request a recommendation backend, universal mood tagging, or fabricated shelf content.

See [Home capabilities](../m14u/web/src/services/music/README.md#home-capabilities) for the current behavior. Offline UI regression fixtures exercise Home browse for both web catalogs and both Android routes. The Android cases simulate native route policy and provider responses. Production Pages served `index-Bi9FvL1l.js`, the earlier deployed UI. Desktop and 390 px Chromium checks found populated JioSaavn shelves and no document overflow. The romance collection opened with 20 tracks, a load-more state, and an import action. The production-backed M14U 1.3.2 APK (version code 6) on Android 13 Waydroid reported ABI 2 and headless/native YouTube capability. Home showed Global charts with mood and genre shelves absent. Daily Top Music Videos - Global opened with 99 tracks, and Play all reached native playing state with position advancing. JioSaavn fallback and the new labels were not verified in that WebView.

## C. Maintainability and documentation

### 8. Home components have accumulated too many responsibilities

**Status:** Addressed for the collection sheet import workflow. The [sheet import hook](../m14u/web/src/components/home/useCollectionSheetImport.ts) owns the picker, create-and-import sequence, and cancellation. The sheet still owns shared feedback and the transition to the destination playlist. The [offline Chromium suite](../m14u/scripts/home-browser.test.mjs) checks paged imports, row-based creation, failure, and cancellation.

**Problem:** At audit, HomePage was about 1,900 lines, HomeCollectionSheet about 775, and CollectionShelves about 659. The accumulated Home commit touched 103 files with roughly 10,400 insertions. This increases the difficulty of understanding ownership and reviewing regressions; file size alone is not a reason to rewrite everything.

**Locate:** [HomePage](../m14u/web/src/pages/HomePage.tsx), [HomeCollectionSheet](../m14u/web/src/components/home/HomeCollectionSheet.tsx), [CollectionShelves](../m14u/web/src/components/home/CollectionShelves.tsx), commit `1f40c49`.

**Done when:** Any refactoring has a specific responsibility boundary and preserves behavior. Reviewable changes separate concerns such as shelf presentation and collection actions without duplicating rules or changing platform ownership. Existing relevant checks remain green.

### 9. Gateway documentation mixes historical scope with current adoption

**Status:** Addressed. [Client ownership](MUSIC-GATEWAY.md#client-ownership) describes current adoption and the dated implementation record identifies the earlier verification scope.

**Problem:** The gateway guide describes actual Home/sidebar adoption but also broadly lists UI migration outside implementation scope. Its dated implementation-verification section says no UI adoption or deployment occurred; that is valid historical context but can be mistaken for current status.

**Locate:** [Music gateway guide](MUSIC-GATEWAY.md), especially Boundaries and Implementation verification; [client contracts](../m14u/web/src/services/music/README.md).

**Done when:** Current adoption and remaining boundaries are unambiguous, while dated verification claims remain clearly historical. Check links and relevant agent guidance. Do not rewrite history to imply earlier checks covered later code.

## D. Session execution and evidence quality

These items describe observed process failures. They are not assertions that the current code still contains the repaired defects. They may be closed through a better review/verification practice rather than runtime changes.

### 10. Delegated work was distracted by obsolete artifacts and changing contracts

**Status:** Closed for delegation practice. In the audit follow-up, issue #3 supplied the Chromium import fixture contract to issue #8 before import-specific tests were added. Issue #7 owned the Home labels and issued the updated accessible shelf name for the test consumer. The integration reused the fixture and applied the accepted name. All four Chromium scenarios passed on the integrated changes. The original coordination failure remains recorded below.

**Problem:** The session acknowledged that a broad brief sent Gemini through old prototype styles, handoffs, and resolved screenshots. Separately, new lanes and target variants were added during parallel implementation, followed by duplicate exports and type mismatches. These are evidence of context/coordination problems, not proof that repository instructions required the wrong implementation.

**Locate:** Home session messages around positions 179–195 and 241–269; current contracts in [music README](../m14u/web/src/services/music/README.md) and [Home hook](../m14u/web/src/hooks/useHomeCollections.ts). Temporary artifacts are not authoritative specifications.

**Done when:** Future work uses the current source and latest accepted requirements, explicit file ownership, and an agreed contract before dependent edits. Historical artifacts are consulted only for a specific unresolved question. Change a repository instruction only if an actual instruction defect is demonstrated.

### 11. Completion claims exceeded the available verification

**Status:** Closed for reporting practice. The [acceptance evidence guide](MAINTENANCE.md#acceptance-evidence) defines what to record and shows how to report the limits of earlier evidence. See issues 1–4 for current coverage and verification status.

**Problem:** “Ready” reports preceded discovery-configuration failures, provider-placeholder artwork fixes, and sparse production Quick picks fixes. Populated fixtures did not expose all live-data conditions. High reviewer scores also did not prove completion; the backend session made a further artist-credit fix after its final scoring round.

**Locate:** Home session's preview removal, discovery, deployment, and Quick picks follow-ups; backend readiness session's final review; [verification notes](MUSIC-GATEWAY.md#review-hardening).

**Done when:** Acceptance reports distinguish automated offline checks, live local-adapter checks, actual browser checks, production checks, and device checks. State tested revision/environment and remaining limits. A score or passing build must not stand in for observed behavior.

### 12. The agent made premature decisions and asked redundant confirmations

**Status:** Historical interaction failure; corrected during the session. **Priority:** Low for code, relevant for future coordination.

**Problem:** The agent synthesized the two prototypes before the user chose a design. Later it asked single-option questions reconfirming already accepted decisions. Both required user correction and added unnecessary churn.

**Locate:** Home session messages around positions 41–59 and 339–350.

**Done when:** Existing accepted decisions are retained; clarification is reserved for genuine unresolved choices. The user remains the design decision-maker where requested. No application code change is implied by this item.

## Already repaired in the reviewed history

Do not automatically reopen these as current defects. They explain why the coverage/process issues matter:

- Premature combined prototype was removed after the user's objection.
- Wrong import destination link, partial “Play all” labeling, and stale import-dialog behavior were reported corrected.
- Preview mode was removed; known JioSaavn placeholder URLs received branded fallbacks.
- Desktop sidebar/navigation and the single empty-library Explore prompt were committed.
- Local development routing was moved to local service adapters.
- Pages artifact extraction was repaired in `66455fe`.
- Sparse Quick picks data and layout were repaired in `188aa4e` and reported verified publicly.

## Scope exclusions

The audit did not establish wholesale hallucination, fabricated implementation, or a specific defective AGENTS.md rule. The strongest supported explanations are broad historical context, contract churn, incomplete acceptance coverage, and overconfident reporting. Accounts, cloud sync, hosted sharing, downloads, external enrichment, and a new recommendation backend were excluded or deferred by the user; their absence is not an issue in this register.
