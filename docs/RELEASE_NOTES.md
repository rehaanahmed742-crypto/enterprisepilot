# Release Notes & Delivery Package — EnterprisePilot

**Status:** Locally complete and verified end-to-end against the hosted development database. **No production deployment. No hosted staging URL.** AI runs in labeled mock mode until a provider key is configured.

## 1. Delivered Capability

- Authenticated Next.js 16 App Router application with Supabase SSR, fail-closed session verification, 5-role RBAC, branch scope guards, and org-admin membership/branch management.
- All 13 migrations applied and checksum-tracked on the hosted Supabase project (`ncjfmyhkakgseianfury`): tenancy/RLS (Stage 05), inventory ledger (06), sales/returns (07), inter-branch transfers (08), procurement (09), deterministic reporting (10), proposals/approvals/execution (12), and the NULL-document-lines corrective migration (`20261210000800`).
- Bounded AI adapter (Vercel AI SDK v6) with four agents (Inventory, Procurement, Sales Intelligence, Coordinator), per-agent tool allowlists, trusted server scope, tool-call budget, redacted `agent_runs`/`agent_steps` logging, and an explicitly labeled deterministic mock when no live provider is configured. `/intelligence` Q&A never mutates business data.
- Manual daily review (`/review`, feature-flagged, DEC-016: no background jobs).
- CSV/JSON reporting export (`GET /api/reports/export`) with spreadsheet formula-injection protection; revenue is never labeled profit.
- Portable GitHub Actions CI (`.github/workflows/ci.yml`) with integration secrets isolated from pull requests.

## 2. Verified Checks (latest full gate, this host)

- `pnpm run check` — **exit 0**:
  - `eslint .`: 0 errors, 0 warnings.
  - `prettier --check .`: passed.
  - `next typegen && tsc --noEmit`: passed.
  - `vitest run` (unit): **114/114 passed**, including AI security/eval boundary tests, the 30-case eval suite (labeled mock), the user-facing-copy audit, and reporting sparkline/forecast tests.
  - `vitest run --config vitest.integration.config.mts`: **35/35 passed** (8 files) against real Supabase PostgreSQL — per-stage RLS/four-eyes/idempotency/immutability suites plus the Stage 14 concurrency suite (oversell race, idempotency race, parallel movements).
  - `next build`: passed; all routes present (`/inventory`, `/sales`, `/transfers`, `/procurement`, `/intelligence`, `/approvals`, `/activity`, `/review`, `/settings`, `/api/reports/export`, `/api/health`).
  - `playwright test`: **26/26 passed** across desktop and mobile projects, 0 skipped.
- `pnpm run db:check`: 13 applied migrations, 0 pending, 0 modified.

## 3. Known Limitations

1. **No live AI provider configured** — all AI behavior is exercised via the labeled deterministic mock/degraded path. Configure a server-only provider key (`OPENAI_API_KEY` / `AI_PROVIDER` / `AI_MODEL_ID`) to enable live mode; core workflows are unaffected either way (AC-AI-04).
2. **No staging or production deployment** — no authorized destination has been provided. The runnable demo environment is localhost (`pnpm run dev`).
3. **No profit reporting** — COGS is not modeled; reports show Gross Sales, Returns and Net Sales only.
4. **No external purchasing, payment, or supplier messaging** — suppliers/POs are internal simulations.
5. Audit history is append-only for application roles; privileged database operators remain outside that enforcement boundary.
6. Local Git on this disk is version history, not an off-machine backup. Push to a remote before relying on Git for recovery.

## 4. Five-Minute Demo Script (localhost)

1. **Sign in** as `admin.primary@demo.enterprisepilot.test`; show the branch selector (BR-NYC/BKN/BOS) and Settings membership matrix. (Simulated data.)
2. **Receive stock + sale:** in `/inventory`, create/receive a SKU, then in `/sales` record a sale and a partial RESTOCKABLE return; balances and ledger reconcile.
3. **Transfer:** in `/transfers`, submit a transfer as `mgr.nyc`, observe four-eyes blocking self-approval, approve as `admin.peer`, dispatch, and confirm receipt as `mgr.bkn`.
4. **Procure:** in `/procurement`, create an internal supplier + SKU cost, create/submit a PO, approve as a peer, and record a partial goods receipt as the destination manager.
5. **Report:** `GET /api/reports/export?startDate=...&endDate=...&format=csv` shows Gross/Returns/Net in the org timezone — explicitly not profit.
6. **AI (mock labeled):** in `/intelligence`, ask the Coordinator a stock question; note the labeled mock/degraded banner and missing-data disclosure.
7. **Propose & execute:** in `/approvals`, create a transfer proposal, edit it (version/hash change), approve as a peer, execute it (creates exactly one transfer), then inspect provenance in `/activity`.

## 5. Synthetic Demo Setup

`pnpm run db:seed` provisions Organization A (`demo-org-a`, "Northstar Retail Group (Demo)", USD, America/New_York, 3 branches) and Organization B (`demo-org-b`, "Beacon Crest Supply (Demo Isolation)", USD, America/Chicago, 1 branch) with 11 `@demo.enterprisepilot.test` persona accounts covering all five roles and separate peer approvers. All records are synthetic. `pnpm run db:cleanup -- --include-demo` removes them without touching the bootstrap admin or unrelated records.

## 6. Production Release Summary

Not performed. Required before any production release: exact authorized destination (Git remote, hosting project, staging database), migration impact review, configuration of all server-only secrets, a live AI provider decision, tested recovery procedure, and resolution of the limitations above. No production deployment is claimed.
