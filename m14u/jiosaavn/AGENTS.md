# Unified JioSaavn service

- Read the [service README](README.md) before changing routes or adapters. Preserve the shared core and each deployment's supported capabilities. Read [origin contracts and rollout](../../docs/jiosaavn/README.md) before changing failover or deployment behavior.
- **Repair and capture:** When diagnosing or fixing JioSaavn scraping or API issues, follow the [repair runbook](docs/REPAIR.md) from triage through verification. Use its exit codes to classify the fault, follow the matching repair branch, and gather live or browser evidence when the runbook calls for it.
- **Media:** Preserve CDN URL validation and consistent explicit quality selection and omitted-quality fallback across Vercel, Worker, and Render. Preserve Render range, conditional range, and HEAD behavior.
- **Evidence:** Keep captured credentials and raw captures out of Git. Stop live capture or probing immediately on a challenge or explicit WAF block and follow the runbook. Keep Playwright dependencies isolated under `scripts/`.
- **Suggestions:** Keep offline Worker coverage for radio success, empty results, and errors. Use the seed artist credit for artist-search fallback and exclude the seed and duplicates.
- **Pagination:** Follow the [catalog pagination contract](../../docs/jiosaavn/README.md#catalog-pagination). Preserve upstream totals including zero and keep the existing request page conventions for each operation.
- **Verification:** Run `pnpm test:backend` and local diagnostics for contract changes. Record verified upstream behavior in [JioSaavn internals](docs/jiosaavn-internals.md).
