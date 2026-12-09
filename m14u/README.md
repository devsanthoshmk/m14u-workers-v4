# M14U project files

This folder is the working directory for M14U's web app, Android app, catalog Worker, and JioSaavn services. See the [repository README](../README.md) for what the project does and how to try it.

- [Shared React app](web/README.md) contains the HTML entry point and source. The [system guide](../docs/README.md) maps the other subsystems.
- [Unified JioSaavn service](jiosaavn/README.md) and its [cold-start repair playbook](jiosaavn/AGENTS.md) cover unified API handlers, offline/live diagnostics (`node jiosaavn/scripts/diagnose-saavn.mjs --local`), and `prepare`-phase legacy cutover from `jiosaavn/jiosaavn-api/` and `jiosaavn/render/`.
- [Setup](../docs/SETUP.md) covers running locally and configuring each host.
- [AGENTS.md](AGENTS.md) and the subsystem instructions cover changes, verification (`pnpm lint`, `pnpm typecheck`, `pnpm test:ui`, `pnpm test:catalog`, `pnpm test:resolver`, `pnpm test:resolver:smoke`, `pnpm test:deploy`, `pnpm test:backend`, `pnpm test:live:smoke`, and `pnpm build`). [Agent tooling](../.agents/README.md) lives at the repository root.
