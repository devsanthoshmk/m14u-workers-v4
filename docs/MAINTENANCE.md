# Maintaining M14U

Start with [Architecture](ARCHITECTURE.md) to locate the layer that owns a behavior. Before changing a shared contract, trace its callers across the UI, console API, and the Android bridge or deployment adapter where applicable. Keep provider-specific shapes at the boundary; pass normalized values to the UI. Add regression coverage for the behavior that failed, including late results after Clear or a newer request when asynchronous state is involved.

Use a code comment to explain a constraint that is not apparent from the implementation: why a fallback is ordered, which runtime owns the state, or why a value must be kept for compatibility. Put cross-layer behavior in the relevant guide under `docs/` and link to it from a scoped `AGENTS.md` when an agent needs to consult it before editing that folder.

Keep session exports, signing material, and private provider credentials out of Git and generated client bundles. The audit removed `cookies-youtube-com.txt` from the working tree and added it to `.gitignore`. Past commits still contain the export. Revoke any sessions it contained at the provider and coordinate history cleanup with repository owners.

## Catalog changes

Use the [gateway extension workflow](MUSIC-GATEWAY-PLAN.md#adding-a-retrieval-route-or-explore-action) for a new catalog retrieval route, provider capability, or Explore action. It gives implementers and independent reviewers the same entry point, fallback contract, and failure cases.

## Acceptance evidence

For Home and music gateway changes, report the observable scenarios checked and the limits of the evidence. For each applicable check, record the tested revision or artifact, environment and relevant configuration, command or steps, and observed result. Link to a run or artifact when available, or give enough detail to reproduce the observation. Mark each evidence type as passed, failed, blocked, not run, or not applicable, with a reason for any gap.

| Evidence | What to record |
| --- | --- |
| Automated offline | Command or CI job, fixture or simulated boundary where relevant, and what passed or failed. If the aggregate also runs Chromium, reference that run in the browser entry and report the browser observations there. |
| Live local adapters | Adapter and profile, real upstream service or CDN exercised, operation, and observed result or network limitation. Identify any part of the path that used fixtures. |
| Real browser | Browser and target, viewport or profile where relevant, fixture or live provider data, and the user-visible result. For affected Home lanes, record relevant data conditions such as sparse Quick picks or provider placeholder artwork. |
| Production | Public target, served revision or deployment ID, relevant configuration or capabilities, and observed API or UI behavior. Label staged candidates separately. A browser run on the deployed site can support both entries for the behavior observed. |
| Android device | Physical device or emulator, Android version, APK revision and build variant, WebView origin, relevant bridge or resolver capabilities, and observed native behavior. Identify any injected failures. |

Scope completion claims to the scenarios observed on the tested revision. After a relevant change, rerun the affected scenario or report it as unverified on the new revision. Review scores describe the review, and a passing build establishes that the artifact built. User-visible behavior needs its own observation.

### Example from the local gateway adoption

This example summarizes the [local adoption record](MUSIC-GATEWAY-PLAN.md#local-adoption-verification). The record does not specify a tested Git SHA, so the revision is unknown for the entries below. Include the revision in new reports.

| Evidence | Recorded result and limits |
| --- | --- |
| Automated offline | Passed. The full offline suite, including Gradle unit tests, passed alongside lint, typecheck, the web build, and local JioSaavn diagnostics. |
| Live local adapters | Passed on rerun. The initial live JioSaavn suite reported Home browse unavailable. The focused retry and full rerun passed within the existing discovery budget. |
| Real browser | Passed for the scenarios recorded. Chromium at 390 and 1440 CSS pixels showed no document-width overflow. A playlist created on Home survived reload and opened from the desktop sidebar. The record does not specify the provider traffic mode for this browser run. |
| Production | Unreported in the adoption record. There is no evidence here for the served revision or Home lanes on the deployed website. |
| Android device | Passed for the scenarios recorded. Android 13 Waydroid used a local development origin and exercised queue order, media controls, and playlist import. The Moto G45 on Android 15 used a local debug origin and ABI 2 with the compatibility resolver. It auto-advanced with the screen off and switched catalogs following injected failures. The APK did not advertise the headless YouTube resolver. |

## Open findings

- **Playback readability:** `NowPlayingPage.tsx` and `playerStore.ts` still combine several responsibilities. Separate behavior into testable units as it changes; first pin down the artwork fallback order across the page, player bar, and native media metadata.
- **Provider requests:** Calibrate catalog timeouts, concurrency caps, and cacheable semantics via `ProviderBudget`. Removed embedded provider credentials.
- **Worker latency:** Request-local Innertube clients may fetch upstream configuration on every catalog request. Measure this overhead and verify live catalog compatibility before disabling the lookup.
- **Android release:** See [GitHub releases](CAPACITOR.md#github-releases) for signing and publishing. Verify the signed update and resolver fallback on a device before distributing broadly.
- **Build:** Vite still reports an oversized initial chunk. Measure the initial route before deciding where to split it. The Android debug build does not replace on-device media checks or signed resolver verification.
