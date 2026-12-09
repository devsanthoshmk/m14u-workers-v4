# M14U agent guide

Read the relevant docs below and the nearest local `AGENTS.md` / `README.md` **before** editing code or configuration. Update every affected `README.md`, `docs/` guide, and `AGENTS.md` **after** updating code so documentation stays current. Use source and build configuration to resolve disagreements with historical notes in `docs/research/`.

- **Navigation:** Use the [system guide](../docs/README.md) to locate a subsystem. Apply its local `AGENTS.md` when editing that folder.
- **Architecture:** Read [the architecture guide](../docs/ARCHITECTURE.md) when changing routes, state ownership, the catalog API, or playback. Trace catalog metadata and stream resolution separately.
- **Music gateway:** Read [the gateway guide](../docs/MUSIC-GATEWAY.md) and [client contracts](web/src/services/music/README.md) before changing Home entity data, playlist imports, gateway provider routes, or local library persistence. Verify gateway changes with `pnpm test:music`, lint and typecheck; keep UI adoption a separate change.
- **Android:** Read [the Android guide](../docs/CAPACITOR.md) for bridge contracts, APK builds, or media-session behavior. Keep TypeScript and Kotlin plugin contracts in sync. Check both browser and native paths when changing queue or transport behavior.
- **Resolver:** Read [live resolver setup](../docs/LIVE-RESOLVER-SETUP.md) when changing bundle signing, delivery, or fallback.
- **Setup:** Read [setup](../docs/SETUP.md) when changing build-time variables, local API routing, or deployments. Use the [JioSaavn guide](../docs/jiosaavn/README.md) to distinguish the metadata and audio services before changing either.
- **JioSaavn:** Start at [the JioSaavn repair playbook](jiosaavn/AGENTS.md) (and [the unified JioSaavn README](jiosaavn/README.md)) when diagnosing, capturing, or repairing the unified JioSaavn service under `jiosaavn/`. During the `prepare` phase, legacy `jiosaavn/jiosaavn-api/` and `jiosaavn/render/` still serve live traffic while `jiosaavn/` stages for cutover.
- **Maintenance:** Read [the maintenance guide](../docs/MAINTENANCE.md) when adding a feature across layers, changing a compatibility fallback, or handling credentials.

## Console testing

For new UI actions, add a corresponding `m14u.*` command. Preserve the `.getState()` API and exports of `usePlayerStore`, `useUIStore`, `useSearchStore`, and `useListStore`. Keep the `routerRef.set()` effect in `AppShell` so console navigation works. Use `act()` or `actAsync()` to log command outcomes, and include UI context in errors. See [console internals](../docs/CONSOLE-API-INTERNALS.md) when changing the harness, and update `help()` and [the quick reference](../docs/CONSOLE-API.md).

## Verification

Run `pnpm lint` and `pnpm typecheck` for TypeScript changes, `pnpm test:ui` for UI or player regressions, `pnpm test:catalog`, `pnpm test:resolver`, `pnpm test:resolver:smoke`, and `pnpm test:deploy` for Worker/resolver/CI changes, `pnpm test:backend` and `node jiosaavn/scripts/diagnose-saavn.mjs --local` for unified or legacy JioSaavn changes, and `pnpm build` for bundling or runtime-entry changes. For changes to Android playback, also verify the affected behavior on a device; browser tests do not exercise the native bridge.

Keep `pnpm test:live` (`node --test scripts/saavn-live.integration.mjs`) separate from offline `pnpm test` and CI/Docker `--network none` suites (`node:24` read-only container gates in [the deployment workflow](../.github/workflows/deploy.yml)). Run `pnpm test:live` when verifying real JioSaavn upstream (`https://www.jiosaavn.com/api.php`) and CDN (`https://aac.saavncdn.com`) behavior via ephemeral loopback listeners and Vite SSR after changes to JioSaavn API routes, adapters, live verifiers ([`scripts/ci/verify-live.mjs`](scripts/ci/verify-live.mjs)), or discovery client modules ([`web/src/services/jiosaavn/`](web/src/services/jiosaavn/README.md), [`web/src/services/homeDiscovery.ts`](web/src/services/homeDiscovery.ts)).

Run `pnpm test:live:smoke` for deployment-gate changes. It exercises real JioSaavn search and playable byte ranges for locally started Vercel and Worker adapters and the Render audio-only relay. Keep pull-request checks offline and block production deployment if the networked smoke fails.

Confirm that affected `README.md`, `docs/`, and `AGENTS.md` files match your changes before finishing. Report checks you could not run.
