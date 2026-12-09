# M14U

M14U is a personal music player for the web and Android. You can search for tracks, build a playback queue, and revisit favorites and recently played songs. Both versions share the same React interface, but each plays audio in a way that fits its platform.

**[Open the web player](https://m14u.pages.dev)** · **[Download the Android APK](https://github.com/devsanthoshmk/m14u-workers-v4/releases/latest/download/m14u.apk)**

## Web and Android

- **Web:** JioSaavn is the default catalog. Switch to Open Audio in Settings to browse music from sources such as Audius and Openverse. The website does not play YouTube tracks.
- **Android:** The app searches YouTube by default. Its native player keeps playing and can advance the queue when the screen is off. JioSaavn is available as a fallback when YouTube playback fails. There is no iOS app yet.

## How M14U works

Cloudflare Pages hosts the shared React interface and the signed Android v2 resolver code. The website opens it directly, and the Android app loads it through Capacitor. The Cloudflare Worker handles Open Audio and YouTube catalog requests, serves `/api/jiosaavn/*` metadata and audio redirect failover (on the same Worker placement, with no India egress guarantee), and temporarily mirrors the signed resolver via Workers Static Assets for `v1.3.1` APKs. The Worker does not run the resolver or relay audio. Android does the work on the phone and plays audio through Media3.

JioSaavn splits metadata and audio across three origins: **Vercel** (Mumbai `bom1`, single wildcard-rewritten `api/dispatch.js`) is primary for both metadata and audio (`302` redirect), **Cloudflare Worker (`m14u-api` on `workers.dev`)** serves `/api/jiosaavn/*` for metadata failover and a second audio redirect, and **Render** serves as the byte-range `/api/audio/:id` audio fallback (unified `start.mjs` runs audio-only by default, a full `unified` deploy reaches Render only after Pages + Worker, and `M14U_RENDER_AUDIO_ONLY=false` restores its metadata routes). The [JioSaavn guide](docs/jiosaavn/README.md) shows where each service lives and which parts of M14U use it.

Keeping the interface and Android resolver separate from the native player means screen changes and signed resolver fixes can ship without a new APK. Changes to the native player or its interface with React still need an APK release.

## Find your way around

The project lives in [`m14u/`](m14u/README.md). Start with the [system guide](docs/README.md), or go straight to the [shared app](m14u/web/src/README.md), [catalog Worker](m14u/web/src/backend/README.md), or [Android code](m14u/android/README.md). The [architecture guide](docs/ARCHITECTURE.md) traces a search and a playback request across those parts.

## Run locally

Use Node.js 22.12 or later and pnpm. From the repository root:

```bash
cd m14u
pnpm install --frozen-lockfile
pnpm dev
```

Vite serves the UI and mounts the Worker catalog API under `/api`. JioSaavn uses hosted services for search and audio. Search and playback still need network access.

## Build and test

The deployment workflow runs offline checks, live JioSaavn search and playback checks, and host-specific production verification. See [deployment setup](docs/SETUP.md#unified-jiosaavn-service--rollout-gate-jiosaavn_migration_mode).

Run these from `m14u/`:

```bash
pnpm build                # Static web build in dist/
pnpm typecheck
pnpm test:ui
pnpm test:catalog
pnpm test:resolver
pnpm test:resolver:smoke
pnpm test:deploy
pnpm test:backend
node jiosaavn/scripts/diagnose-saavn.mjs --local
pnpm test:live:smoke      # Live JioSaavn pre-deploy gate
pnpm test:live            # Full live JioSaavn integration suite
pnpm lint
pnpm android:build        # Requires the Android SDK and JDK 21
```

`pnpm test` runs the offline suites (`test:ui`, `test:catalog`, `test:resolver`, `test:resolver:smoke`, `test:deploy`, `test:backend`, and `test:android`). `pnpm test:live` stays separate: it runs `node --test scripts/saavn-live.integration.mjs` against real `https://www.jiosaavn.com/api.php` and `https://aac.saavncdn.com` via ephemeral local loopback servers (requires network access; no UI dev server or deploy tokens needed).

See the [setup guide](docs/SETUP.md) for environment variables and hosting, the [Android build guide](docs/CAPACITOR.md) for APKs and device checks, and the [project's AGENTS.md](m14u/AGENTS.md) for editing and verification rules.
