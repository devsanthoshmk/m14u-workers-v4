# Shared React app

[`index.html`](index.html) loads the React entry point. See the [source guide](src/README.md) for pages, playback, catalog code, and the Worker entry point.

Vite, TypeScript (`tsconfig.json`, `tsconfig.app.json`, `tsconfig.node.json`), and Tailwind configuration live here with the app. Run `pnpm dev`, `pnpm build`, and `pnpm typecheck` from `m14u/`. Vite reads environment files from `m14u/`, keeps shared static files in `m14u/public/`, and writes `m14u/dist/` for Pages and Capacitor. The package manifest, lockfile, and lint config cover the whole project and stay in `m14u/`.

[`vite.dev.config.ts`](vite.dev.config.ts) extends `vite.config.ts` for `pnpm dev` and points the browser at the [same-origin catalog and JioSaavn adapters](../../docs/SETUP.md#web-development).
