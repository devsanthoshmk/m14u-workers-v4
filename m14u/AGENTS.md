# M14U agent guide

Follow the repository's [documentation lifecycle](../AGENTS.md#documentation-lifecycle-required-on-every-task). Use source and build configuration to resolve disagreements with historical notes in `docs/research/`.

- **Navigation:** Use the [system guide](../docs/README.md) to locate a subsystem. Apply its local `AGENTS.md` when editing that folder.
- **Architecture:** Read [the architecture guide](../docs/ARCHITECTURE.md) when changing routes, state ownership, the catalog API, or playback. Trace catalog metadata and stream resolution separately.
- **Music gateway:** Read [current ownership](../docs/MUSIC-GATEWAY.md#client-ownership) and [client contracts](web/src/services/music/README.md) for catalog access, discovery, Explore, playlist imports, and local library changes. Follow [the extension workflow](../docs/MUSIC-GATEWAY-PLAN.md#adding-a-retrieval-route-or-explore-action) for new retrieval routes, UI actions, and delegated work.
- **Android:** Read [the Android guide](../docs/CAPACITOR.md) for bridge contracts, APK builds, or media-session behavior. Keep TypeScript and Kotlin plugin contracts in sync. Check both browser and native paths when changing queue or transport behavior.
- **Resolver:** Read [live resolver setup](../docs/LIVE-RESOLVER-SETUP.md) when changing bundle signing, delivery, or fallback.
- **Setup:** Read [setup](../docs/SETUP.md) when changing build-time variables, local API routing, or deployments. Use the [JioSaavn guide](../docs/jiosaavn/README.md) to distinguish the metadata and audio services before changing either.
- **JioSaavn:** Follow the [repair runbook](jiosaavn/docs/REPAIR.md) for upstream/API, CDN, and origin-failover incidents. Read the [service instructions](jiosaavn/AGENTS.md) and [service README](jiosaavn/README.md) before editing service code.
- **Maintenance:** Read [the maintenance guide](../docs/MAINTENANCE.md) when adding a feature across layers, changing a compatibility fallback, or handling credentials.

## Shared code

- Keep new and modified core logic platform-independent. Do not add platform checks such as `isNative()` or `isAndroid()`, Capacitor imports, or browser and DOM globals to shared core modules. Use typed interfaces for behavior that varies, with concrete browser and Android adapters selected at the application boundary.
- Reuse existing adapters and keep each business rule in one place. Fix errors at their owning layer and preserve useful failure signals. Avoid inline adapter bypasses and masked errors. Document any temporary workaround with its scope, reason, and removal condition.
- **Playback and catalog runtime.** Follow the [implemented platform boundaries](../docs/PLATFORM-BOUNDARY-PLAN.md#implemented-boundaries) when changing the player, catalog selection, or fallback. Keep the targeted dependency check in `scripts/player-orchestration.test.mjs` aligned with shared core ownership.

- Keep shared code readable for manual maintenance. Use names that describe the behavior, keep ownership clear, and explain compatibility constraints near the code that enforces them.
- Check which runtimes execute changed code. For shared playback, trace browser and Android paths, including older APK capabilities when changing the bridge or its payloads. For service changes, trace the affected Vercel, Worker, and Render profiles.
- Preserve performance constraints at the affected boundary. For changes to startup, playback, or provider I/O, check the relevant bundle, device behavior, or request budget. Capture before and after measurements when claiming an optimization.

## Console testing

For new UI actions, add a corresponding `m14u.*` command. Preserve the `.getState()` API and exports of `usePlayerStore`, `useUIStore`, `useSearchStore`, and `useListStore`. Keep the `routerRef.set()` effect in `AppShell` so console navigation works. Use `act()` or `actAsync()` to log command outcomes, and include UI context in errors. See [console internals](../docs/CONSOLE-API-INTERNALS.md) when changing the harness, and update `help()` and [the quick reference](../docs/CONSOLE-API.md).

## Verification

Run `pnpm lint` and `pnpm typecheck` for TypeScript changes, `pnpm test:ui` for UI or player regressions, `pnpm test:catalog`, `pnpm test:resolver`, `pnpm test:resolver:smoke`, and `pnpm test:deploy` for Worker/resolver/CI changes, `pnpm test:backend` and `node jiosaavn/scripts/diagnose-saavn.mjs --local` for unified or legacy JioSaavn changes, and `pnpm build` for bundling or runtime-entry changes. For changes to Android playback, also verify the affected behavior on a device; browser tests do not exercise the native bridge.

Keep `pnpm test:live` (`node --test scripts/saavn-live.integration.mjs`) separate from offline `pnpm test` and CI/Docker `--network none` suites (`node:24` read-only container gates in [the deployment workflow](../.github/workflows/deploy.yml)). Run `pnpm test:live` when verifying real JioSaavn upstream (`https://www.jiosaavn.com/api.php`) and CDN (`https://aac.saavncdn.com`) behavior via ephemeral loopback listeners and Vite SSR after changes to JioSaavn API routes, adapters, live verifiers ([`scripts/ci/verify-live.mjs`](scripts/ci/verify-live.mjs)), or discovery client modules ([`web/src/services/jiosaavn/`](web/src/services/jiosaavn/README.md), [`web/src/services/homeDiscovery.ts`](web/src/services/homeDiscovery.ts)).

Run `pnpm test:live:smoke` for deployment-gate changes. It exercises real JioSaavn search and playable byte ranges for locally started Vercel and Worker adapters and the Render audio-only relay. Keep pull-request verification offline with respect to JioSaavn upstream and the CDN. Production deploys and manual dry runs require the live smoke gate.

Run the [opt-in live YouTube probe](scripts/README.md#live-youtube-release-probe) for critical changed YouTube operations before release. Keep it outside offline checks. Follow the [gateway release policy](../docs/MUSIC-GATEWAY.md#verification-and-adoption) for evidence and release decisions.

Run the [local Chromium suite](scripts/README.md#checks) with `pnpm test:browser` or as part of `pnpm test` before merging Home changes.

Report checks you could not run.

Use the [acceptance evidence guide](../docs/MAINTENANCE.md#acceptance-evidence) when reporting Home or music gateway verification.
