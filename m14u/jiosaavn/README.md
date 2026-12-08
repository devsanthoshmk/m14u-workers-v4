# Unified JioSaavn API (`m14u/jiosaavn/`)

Repository-owned, dependency-free Node (`22.x || 24.x`, ESM) service serving both the **Vercel** redirect origin (`bom1`, `302` to `https://aac.saavncdn.com/...`) and the **Render** byte-range audio relay & compatibility catalog origin from one shared core.

For repair workflows, exit codes, and browser capture escalation, start at [`AGENTS.md`](AGENTS.md).

## Unified layout

- [`core/`](core/) — shared upstream client (`client.mjs`), pure-JS DES-ECB decryption & strict CDN allowlist (`des.mjs`), legacy + normalized response normalizers (`normalize.mjs`), unified origin-aware router (`routes.mjs`), and Vercel adapter (`vercel.mjs`).
- [`api/`](api/) — thin Vercel serverless entrypoints (`/api/version`, `/api/search/songs`, `/api/audio/:id`, `/api/songs`, `/api/songs/:id`, `/api/songs/:id/suggestions`, `/api/trending`, `/api/browse`) configured by [`vercel.json`](vercel.json) (`bom1`, `maxDuration: 15`, `.vercelignore` excludes tests/scripts/docs/legacy folders).
- [`web.mjs`](web.mjs) & [`start.mjs`](start.mjs) — Render HTTP server (`node:http`) with `/healthz`, streaming byte-range `/api/audio/:id` relay (`206`, `If-Range`, `416`, `HEAD`), and optional static `dist` mode.
- [`scripts/`](scripts/) — zero-dependency diagnostic CLI ([`diagnose-saavn.mjs`](scripts/diagnose-saavn.mjs)) and isolated optional Playwright capture helper ([`inspect-jiosaavn.mjs`](scripts/inspect-jiosaavn.mjs), with its own isolated [`scripts/package.json`](scripts/package.json) and `package-lock.json`).
- [`docs/`](docs/) — empirically verified [`jiosaavn-internals.md`](docs/jiosaavn-internals.md) and fallback [`playwright-cli-skill.md`](docs/playwright-cli-skill.md).
- [`test/`](test/) — offline unit & loopback integration suites (`core.test.mjs`, `vercel.test.mjs`, `render.test.mjs`, `scripts.test.mjs`).

## Local run & verification commands

From `m14u/`:

```bash
# Run all unit tests offline (core, Vercel, Render, scripts)
node --test jiosaavn/test/*.test.mjs

# Run deterministic offline diagnostics (DES vectors + Vercel in-process + Render loopback)
node jiosaavn/scripts/diagnose-saavn.mjs --local

# Run bounded live diagnostics across api.php, CDN, Vercel, and Render
node jiosaavn/scripts/diagnose-saavn.mjs

# Run live diagnostics against a started local origin (or add --live)
node jiosaavn/scripts/diagnose-saavn.mjs --live --origin http://127.0.0.1:10000

# Run the zero-mock live integration suite (requires network; separate from offline pnpm test)
pnpm test:live

# Start the unified Render server locally on PORT || 10000
node --conditions=production jiosaavn/start.mjs
```

From `m14u/jiosaavn/`, drop the leading `jiosaavn/` prefix (e.g., `node --test test/*.test.mjs`, `node --conditions=production start.mjs`; run `pnpm test:live` from `m14u/`).

### Zero-mock live integration (`pnpm test:live`)

Alongside `node jiosaavn/scripts/diagnose-saavn.mjs --live`, `pnpm test:live` (`node --test scripts/saavn-live.integration.mjs` via [`../scripts/saavn-live.integration.mjs`](../scripts/saavn-live.integration.mjs)) tests the unified Vercel router, Render server, and Vite SSR web discovery clients against live `https://www.jiosaavn.com/api.php` and `https://aac.saavncdn.com` without mocks, UI dev servers, or deploy tokens:

- **Expected evidence:** All 6 discovery categories (`trending`, `featuredPlaylist`, `chart`, `mood`, `genre`, `suggestions`), CDN `206` byte-range requests with matching strong `ETag` (and Render range relay), regional & `urdu` language controls, `channel.getDetails` browse enrichment, and catalog routes (`/api/songs`, `/api/albums`, `/api/playlists`, `/api/artists`, `/api/search/*`).
- **Triage (`[LIVE_EVIDENCE_UNAVAILABLE]` vs. contract failure):** `[LIVE_EVIDENCE_UNAVAILABLE]` indicates a blocked vantage or upstream throttling (e.g., Akamai `403` / `errors.edgesuite.net` or `429` rate limits) rather than a code defect; see [`AGENTS.md`](AGENTS.md) for escalation rules. Schema, DES, header, or client normalization errors fail as contract regressions.

## Upstream payload validation

Render compatibility routes retain their legacy success models (`search`, `audio`, `version`, `albums`, `playlists`, `artists`; `/api/songs/:id/suggestions` is omitted from `BASE_RENDER_CAPABILITIES` and returns `404` by default because upstream `webradio.getSong` returns `"No new song found for current radio."` from Render's Singapore egress IP). A malformed entity row in a result or nested catalog list returns `502`. A valid empty search returns `200` with empty results. A missing catalog entity returns `404`. See [upstream internals](docs/jiosaavn-internals.md) for the limits of the live language evidence.

## Legacy-folder cutover status

The legacy roots [`jiosaavn-api/`](jiosaavn-api/README.md) (Vercel) and [`render/`](render/README.md) (Render) remain temporarily alongside the unified implementation during staged production cutover:

1. **Unified code ready locally:** `core/`, `api/`, `web.mjs`, `start.mjs`, `scripts/`, `docs/`, and `test/` implement and test the unified contract.
2. **Transitional retention:** `jiosaavn-api/` and `render/` are kept intact until CI selectors, Render (`rootDir: m14u/jiosaavn`, `node --conditions=production start.mjs`), and Vercel (`--cwd jiosaavn`) complete staged cutover and rollback verification.
3. **Post-cutover cleanup:** Once both production origins serve the unified release with verified rollback targets, remove `jiosaavn-api/` and `render/`.
