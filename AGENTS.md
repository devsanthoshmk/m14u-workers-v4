# Repository instructions

## Documentation lifecycle (required on every task)

1. **Before editing:** Read the [project agent guide](m14u/AGENTS.md), applicable subsystem `AGENTS.md` and `README.md` files, and the linked guides for each affected area. Follow subsystem instructions even when a fix starts in a different directory.
2. **In the same change:** Update affected `README.md`, `docs/` guides, and `AGENTS.md` whenever behavior, architecture, routes, commands, environment variables, contracts, file layout, verification, or CI/hosting configuration changes. For console command changes, also update [the console reference](docs/CONSOLE-API.md) and `m14u.help()`. Apply this requirement to fixes and follow-up edits without waiting for a separate documentation request.
3. **Before finishing:** Compare the final diff with the affected guides and agent instructions. Check changed internal links and heading anchors. Report which docs you updated, why no doc changes were needed when applicable, or any documentation gap you could not resolve.

**JioSaavn incidents:** When diagnosing or fixing upstream/API, CDN, or origin-failover behavior, follow the [repair runbook](m14u/jiosaavn/docs/REPAIR.md) from triage through verification. This also applies when the issue surfaces in the Worker, web client, Android playback, or CI. Use the runbook's exit codes and repair branches, and gather live evidence when applicable.

## Agent skills

- Use the repository's shared skills in [`.agents/skills/`](.agents/skills/). When a task matches a skill, load it through the current agent's skill support or read its `SKILL.md` directly from the repository root.

## Project and hosting paths

- **Project:** Run project commands from `m14u/` and follow the nearest subsystem instructions.
- **Hosting paths:** Read [setup](docs/SETUP.md) before moving deployment inputs. GitHub workflows and the Render Blueprint stay at the repository root; their paths start with `m14u/` when resolved from the checkout root.

## Verification

- **Offline suites vs. live JioSaavn integration:** `pnpm test`, `node --test jiosaavn/test/*.test.mjs`, `node jiosaavn/scripts/diagnose-saavn.mjs --local`, and the deployment workflow's `node:24` read-only `--network none` Docker container tests run completely offline. Keep `pnpm test:live` separate and run it from `m14u/` only when verifying real JioSaavn upstream (`https://www.jiosaavn.com/api.php`) and CDN (`https://aac.saavncdn.com`) behavior after changes to JioSaavn API routes, adapters, live verifiers, or discovery client modules. See [`m14u/AGENTS.md`](m14u/AGENTS.md#verification).
