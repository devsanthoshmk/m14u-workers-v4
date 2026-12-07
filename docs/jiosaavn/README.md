# JioSaavn

M14U uses two separately deployed JioSaavn services: **Vercel** is primary for both search and audio (`302` redirect to `https://aac.saavncdn.com/...`), and **Render** acts as fallback for both (with byte-range `/api/audio/:id` streaming and catalog compatibility routes).

For repair workflows, exit codes, and browser capture escalation, start at the [JioSaavn repair playbook](../../m14u/jiosaavn/AGENTS.md) and [`jiosaavn-internals.md`](../../m14u/jiosaavn/docs/jiosaavn-internals.md).

## Unified service (`m14u/jiosaavn/`) vs. `prepare`-phase legacy roots

The repository now includes a single, dependency-free Node (`22.x || 24.x`, ESM) unified service under [`m14u/jiosaavn/`](../../m14u/jiosaavn/README.md):

- **Unified code (`m14u/jiosaavn/`):** [`core/`](../../m14u/jiosaavn/core/) (`client.mjs`, `des.mjs`, `normalize.mjs`, `routes.mjs`, `vercel.mjs`), [`api/`](../../m14u/jiosaavn/api/) (Vercel entrypoints + [`vercel.json`](../../m14u/jiosaavn/vercel.json)), [`web.mjs`](../../m14u/jiosaavn/web.mjs) & [`start.mjs`](../../m14u/jiosaavn/start.mjs) (Render HTTP server), [`scripts/`](../../m14u/jiosaavn/scripts/) (`diagnose-saavn.mjs`, `inspect-jiosaavn.mjs`), and [`test/`](../../m14u/jiosaavn/test/).
- **Live legacy roots during `prepare`:** [`jiosaavn/jiosaavn-api/`](../../m14u/jiosaavn/jiosaavn-api/README.md) (Vercel) and [`jiosaavn/render/`](../../m14u/jiosaavn/render/README.md) (Render) remain intact and continue serving production traffic while `JIOSAAVN_MIGRATION_MODE=prepare`. They are retired only after staged cutover and rollback verification succeed on both origins.

## Unified contracts & discovery

- **`GET /api/version`:** Returns `{ success: true, data: { contractVersion: 1, commit, mode: "redirect" | "relay", capabilities } }` with `Cache-Control: no-store`. Legacy builds return `404`.
- **Search & entity decoding (`format=normalized`):** `/api/search/songs` and `/api/songs/:id/suggestions` accept `format=normalized`, returning `meta: { entitiesDecoded: true }` for updated web clients while preserving legacy-compatible payloads for older cached bundles.
- **Song & discovery routes:** Unified core adds `/api/songs` / `/api/songs/:id`, `/api/songs/:id/suggestions`, `/api/trending`, and `/api/browse` (language-filtered via `language` or `languages` CSV, max 3 supported languages such as `hindi`, `tamil`), while Render retains `/api/search`, `/api/search/{albums,artists,playlists}`, `/api/albums`, `/api/playlists`, and `/api/artists*` compatibility routes plus `/healthz`.
- **Catalog payload validation:** Malformed rows in upstream compatibility result lists, including nested album, playlist, or artist lists, return `502`. Valid empty search results return `200` and absent catalog entities return `404`.
- **Audio wire contract:** Vercel serves `GET`/`HEAD /api/audio/:id` as a `302` to validated `https://aac.saavncdn.com/...` (`bom1`, `maxDuration: 15`); Render proxies `/api/audio/:id` with `200`/`206`/`416`, `Range`/`If-Range` forwarding, `HEAD`, and strong `ETag` preservation.

## Staged rollout & atomic rollback (`JIOSAAVN_MIGRATION_MODE`)

The [unified deploy workflow](../../.github/workflows/deploy.yml) gates JioSaavn production mutations through `JIOSAAVN_MIGRATION_MODE`:

1. `prepare` (default): JioSaavn deploys stay disabled while `jiosaavn-api/` and `render/` continue serving.
2. `render-cutover`: Enables Render deploy with profile `unified-baseline` after updating Render service settings to `rootDir: m14u/jiosaavn`, `buildCommand: node --check start.mjs`, `startCommand: node --conditions=production start.mjs`, and `healthCheckPath: /healthz`. Rollback uses Render `POST /v1/services/{id}/rollback` (artifact restore + new deploy ID polling; does not reset persistent dashboard/Blueprint `rootDir`/`buildCommand`/`startCommand` settings).
3. `vercel-cutover`: Enables unified Vercel deploy (`--cwd jiosaavn`) via staged `vercel@54.4.1 deploy --prod --skip-domain --yes`, `/v4/aliases` + `/v13/deployments` verification, and `vercel promote` / `vercel rollback`.
4. `unified`: Both Vercel and Render deploy from `m14u/jiosaavn/`. Verify the `discovery` profile on both production origins before approving their commit pair for Home in the Pages build. See [Setup](../SETUP.md#unified-jiosaavn-service--rollout-gate-jiosaavn_migration_mode).

## Diagnostics & local checks

From `m14u/`:

```bash
node --test jiosaavn/test/*.test.mjs
node jiosaavn/scripts/diagnose-saavn.mjs --local
node jiosaavn/scripts/diagnose-saavn.mjs
```

## App and Worker callers

- The [JioSaavn app modules](../../m14u/web/src/services/jiosaavn/README.md) call Vercel first and fail over to Render for both search and audio playback, check `/api/version` capabilities before requesting `trending`, `browse`, or `suggestions`, handle queue refills (`recommendSaavnTracks` + `startSaavnQueue`) and Android fallback without any JioSaavn code in the catalog Worker.

See [Setup](../SETUP.md) for origin variables, Render/Vercel provider settings, and CI secrets.
