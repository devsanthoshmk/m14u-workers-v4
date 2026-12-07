# Repository instructions

## Documentation lifecycle (required on every task)

1. **Read before editing:** Before modifying code, scripts, workflows, or configuration, read [m14u/AGENTS.md](m14u/AGENTS.md), the nearest subsystem `AGENTS.md` / `README.md`, and every linked `docs/` guide for the area you are changing.
2. **Update after editing:** Whenever a task changes behavior, routes, commands, environment variables, contracts, file layout, or CI/hosting config, update every affected `README.md`, `docs/` guide, and `AGENTS.md` (plus `docs/CONSOLE-API.md` and `m14u.help()` for console commands) before finishing.

## Agent skills

- Use the repository's shared skills in [`.agents/skills/`](.agents/skills/). When a task matches a skill, load it through the current agent's skill support or read its `SKILL.md` directly from the repository root.

## Project and hosting paths

- **Project:** Run project commands from `m14u/` and follow the nearest subsystem instructions.
- **Hosting paths:** Read [setup](docs/SETUP.md) before moving deployment inputs. GitHub workflows and the Render Blueprint stay at the repository root; their paths start with `m14u/` when resolved from the checkout root.

## Verification

- **Offline suites vs. live JioSaavn integration:** `pnpm test`, `node --test jiosaavn/test/*.test.mjs`, `node jiosaavn/scripts/diagnose-saavn.mjs --local`, and the deployment workflow's `node:24` read-only `--network none` Docker container tests run completely offline. Keep `pnpm test:live` separate and run it from `m14u/` only when verifying real JioSaavn upstream (`https://www.jiosaavn.com/api.php`) and CDN (`https://aac.saavncdn.com`) behavior after changes to JioSaavn API routes, adapters, live verifiers, or discovery client modules. See [`m14u/AGENTS.md`](m14u/AGENTS.md#verification).
