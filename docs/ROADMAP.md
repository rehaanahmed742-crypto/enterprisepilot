# Implementation Roadmap — EnterprisePilot

**Related:** [README](../README.md) | [PROJECT_STATUS](PROJECT_STATUS.md) | [DECISIONS](DECISIONS.md) | [HANDOFF](HANDOFF.md) | [REQUIREMENTS_TRACEABILITY](REQUIREMENTS_TRACEABILITY.md)

**Completion Rule:** Mark a stage `[x] Complete` **only** when all of its deliverables and required verification checks are satisfied. Otherwise mark it `[~] Partial`, `[!] Blocked`, or `[ ] Pending`.

## Numbered Implementation Checklist

- [x] **01.** Environment verification and project records.
- [x] **02.** Requirements, user stories, and acceptance criteria.
- [x] **03.** Architecture, database design, and workflow states.
- [x] **04.** Application scaffold and development tooling.
- [x] **05.** Authentication, memberships, and database security. _(Complete: `20261209000100..400` applied to `ncjfmyhkakgseianfury`, admin bootstrapped, 2-org demo fixtures seeded, `4/4` real DB RLS integration tests and `15/15` Playwright E2E checks passed.)_
- [x] **06.** Inventory management and stock ledger. _(Complete: migration `20261210000100` (+ repairs `00150`) applied; `/inventory` workspace with SKU CRUD/archival, receiving, adjustments, low-stock alerts and ledger history; real-DB integration and Playwright E2E pass.)_
- [x] **07.** Sales and returns. _(Complete: migration `20261210000200` applied; POS checkout + restockable/damaged returns with idempotency; real-DB integration and Playwright E2E pass.)_
- [x] **08.** Inter-branch stock transfers. _(Complete: migration `20261210000300` applied; request/approve(four-eyes)/dispatch/receive lifecycle with in-transit tracking; real-DB integration and Playwright E2E pass.)_
- [x] **09.** Suppliers, purchase orders, and goods receipts. _(Complete: migration `20261210000400` applied; internal supplier directory, supplier SKU costs, PO lifecycle with four-eyes approval, partial/complete goods receipts; real-DB integration and Playwright E2E pass.)_
- [x] **10.** Sales reporting and branch comparisons. _(Complete: migration `20261210000500` applied; deterministic gross/returns/net reporting in org timezone, branch comparison, daily trend, best sellers, low-stock and pending-operations RPCs, CSV/JSON export with formula-injection protection; real-DB integration matches independent SQL.)_
- [~] **11.** AI tools and four bounded agent modules. _(Vercel AI SDK v6 adapter, per-agent tool allowlists, trusted server scope, `/intelligence` Q&A workspace with graceful degradation, and labeled mock pass; live via OpenRouter since 2026-12-10 (DEC-022, smoke-verified), so full live-model quality/latency evidence is still pending.)_
- [x] **12.** Persistent proposals, approvals, and execution. _(Complete: migrations `20261210000600`/`00700` applied; versioned hash-bound proposals, four-eyes approval, idempotent execution into transfers/POs, expiry sweep, Approvals queue and Audit Activity UI; real-DB integration and Playwright E2E pass.)_
- [~] **13.** Daily review workflow and operational controls. _(Manual review server action + `/review` UI + feature flag implemented and unit-covered via the AI adapter; no background job queue by design (DEC-016); a dedicated browser spec is not yet written.)_
- [~] **14.** Security, concurrency, browser, and AI evaluation tests. _(Real-DB RLS/security suites per stage, dedicated concurrency suite (oversell race, idempotency race, parallel movements), full Playwright browser suite, and the 30-case AI eval suite pass in labeled mock mode; OpenRouter live provider configured + smoke-verified (DEC-022), full live-provider evaluations remain pending.)_
- [~] **15.** Continuous integration and deployment preparation. _(GitHub Actions workflow (verify + gated integration jobs) and `docs/DEPLOYMENT.md` prepared; not yet executed on a Git remote because none is configured.)_
- [x] **16.** Staging deployment and smoke tests. _(Complete: deployed to Vercel project `iffu1/enterprisepilot` on 2026-12-10 with production env vars; `https://enterprisepilot-iota.vercel.app/api/health` and `/login` return 200.)_
- [~] **17.** Release documentation, demo, and authorized deployment. _(Release notes and runnable localhost demo script in `docs/RELEASE_NOTES.md`; no authorized production deployment performed.)_
