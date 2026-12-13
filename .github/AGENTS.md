# CI and release workflows

- Keep workflow definitions at the repository root. Resolve shell paths from the step's working directory and action paths from the workspace unless the action specifies another base.
- Run `pnpm test:music` in offline web validation before deployment, APK builds, and youtubei.js dependency updates. Keep provider live probes in separate steps.
- Run the Home Chromium suite in deployment validation using the isolated Playwright install. The suite routes provider requests to fixtures.
- **Deployments:** Read [Setup](../docs/SETUP.md#unified-jiosaavn-service--rollout-gate-jiosaavn_migration_mode) and [CI script rules](../m14u/scripts/AGENTS.md) before changing triggers, target selection, verification, or rollback. Preserve commit pinning, per-origin serialization, main freshness checks, artifact identity, and candidate and rollback verification.
- **Android releases:** Read [GitHub releases](../docs/CAPACITOR.md#github-releases) before changing signing, versioning, or publication. Preserve the distinction between a debug artifact, release signing verification, and stable-tag publication.
- **Resolver sync and signing:** Read [live resolver setup](../docs/LIVE-RESOLVER-SETUP.md) before changing sync triggers, smoke checks, bundle signing, or delivery.

- Pages artifacts downloaded by immutable ID must use `merge-multiple: true` and verify `m14u/dist/index.html` before invoking the atomic deploy script. ID-based downloads otherwise add a named directory layer.
