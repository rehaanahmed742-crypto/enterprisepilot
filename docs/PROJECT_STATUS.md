# Project Status — EnterprisePilot

**Related:** [AGENTS](../AGENTS.md) | [LOCAL_DEVELOPMENT](LOCAL_DEVELOPMENT.md) | [DATABASE_SETUP](DATABASE_SETUP.md) | [AUTHENTICATION](AUTHENTICATION.md) | [STAGE_05_VALIDATION](STAGE_05_VALIDATION.md) | [ROADMAP](ROADMAP.md) | [HANDOFF](HANDOFF.md) | [RELEASE_NOTES](RELEASE_NOTES.md)

## Current Stage

- **Completed:** Stages `01`–`10` and `12` (application + database + tests).
- **Implemented (live AI via OpenRouter):** Stage `11` (bounded AI Q&A live through OpenRouter, DEC-022; labeled mock retained for tests, forced-off, and provider failure), Stage `13` (manual daily review).
- **In progress:** Stage `14` (security/concurrency/browser/AI-eval suites in mock mode), Stage `15` (CI workflow prepared, not yet executed on a remote), Stage `17` (release notes/demo).
- **Blocked:** Stage `16` (no staging destination or access provided; localhost is the demo environment).
- **Target Database Verified:** Hosted Supabase project `ncjfmyhkakgseianfury` reachable via session pooler `aws-1-ap-northeast-1.pooler.supabase.com:5432` and HTTPS `https://ncjfmyhkakgseianfury.supabase.co`. All 12 migrations (`20261209000100` … `20261210000700`) are applied and checksum-tracked.

## What Was Built (Stages 06–13)

- **06 Inventory:** SKU catalog CRUD/archival, branch stock balances, receiving and adjustments with append-only ledger, low-stock alerts (`/inventory`).
- **07 Sales & returns:** atomic checkout and returns (restockable/damaged) with idempotency (`/sales`).
- **08 Transfers:** draft → submit → four-eyes approve → dispatch → receive lifecycle with in-transit tracking (`/transfers`).
- **09 Procurement:** internal-only suppliers, supplier SKU costs, purchase orders with four-eyes approval, partial/complete goods receipts (`/procurement`).
- **10 Reporting:** deterministic gross/returns/net sales, branch comparison, daily trend, best sellers, low-stock and pending-operations RPCs in organization timezone; CSV/JSON export (`GET /api/reports/export`) with spreadsheet formula-injection protection. Revenue is never labeled profit.
- **11 AI:** Vercel AI SDK v6 adapter with four bounded agents (Inventory, Procurement, Sales Intelligence, Coordinator), per-agent tool allowlists, trusted server scope, redacted `agent_runs`/`agent_steps` logging via `fn_log_agent_run`, live via `AI_PROVIDER=openrouter` + `OPENROUTER_API_KEY` (DEC-022; smoke-verified 2026-12-10: tool call + structured output in ~3.4s), with a labeled deterministic mock when no provider key is configured or `EP_AI_MOCK=1` (`/intelligence`). Tool-call budget is enforced in `BoundedTools`.
- **12 Proposals:** persistent versioned, hash-bound proposals with immutable versions/approvals/executions, four-eyes review, edit-invalidation, expiry sweep, and idempotent execution into transfers or internal POs (`/approvals`, `/activity`).
- **13 Daily review:** manual, feature-flagged daily review action + `/review` UI (DEC-016: no background jobs).

## Notable Fixes

- SSR/hydration mismatch from client-generated idempotency keys in the inventory workspace (seeded server-side, following the sales pattern).
- SQL syntax error in `20261210000700_stage12_execution.sql` (`EXCEPTION WHEN SQLSTATE 'a', 'b'` → `OR` chain); applied directly and recorded with its checksum.
- DST bug in reporting range resolution (timezone offset iteration) caught by unit tests.
- Shell E2E expectations updated for the now-live `/procurement`, `/intelligence`, `/approvals`, `/activity` modules; procurement E2E scoped to the correct PO card and the real Receive Goods flow; Playwright timeouts raised for hosted-pooler latency.

## Verification

- `pnpm run db:check` — **passed** (12 applied, 0 pending, 0 modified).
- `pnpm run check` (eslint, prettier, typecheck, unit, real-DB integration, production build, Playwright) — see [RELEASE_NOTES](RELEASE_NOTES.md) for the latest recorded counts.
- Concurrency suite (`tests/integration/stage14-concurrency.test.ts`) proves: exactly one winner in an oversell race for the last unit, single-decrement idempotent replay under concurrency, and independent parallel stock movements reconciling to the ledger.

## Known Limitations

1. **Full live AI evaluation pending** — OpenRouter live mode is configured and smoke-verified (tool call + structured output), but the 30-case live-provider evaluation and recorded latency evidence (Stage 14) are not yet run; automated tests still force labeled mock (`EP_AI_MOCK=1`). Core workflows are unaffected either way (AC-AI-04).
2. **No staging/production deployment** — no authorized destination; localhost preview only.
3. **No profit reporting** — COGS is not modeled; reports show Gross Sales, Returns, Net Sales.
4. **No external purchasing/payment/supplier messaging** — suppliers and POs are internal simulations.
5. Local Git on this disk is version history, not an off-machine backup.
