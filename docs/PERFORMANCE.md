# Performance budgets & notes — EnterprisePilot

Status: budgets defined 2026-12-10. Baselines honestly **not yet captured** —
no fresh `pnpm run check`/profiling run after the improvement slices (runner
execution is operator-gated; see RUNBOOK). Do not treat targets as measured.

## Budgets (targets, to be verified on staging)

| Route/flow | Budget |
| --- | --- |
| `/login` | Interactive ≤ 2.5 s on 4G; no blocking third-party scripts |
| POS / sales checkout | Server round-trip ≤ 1 s p95 (excl. network); idempotent replay safe |
| Inventory lists | First page ≤ 50 rows; explicit column lists, no `select("*")` |
| Reports (Overview + export) | ≤ 3 s p95 for 366-day range; report export rate-limited (30/min/IP) |
| AI Q&A | 10/min/user; total timeout 30 s, per-step 10 s, max 2 retries (adapter) |

## Query discipline

- Services use explicit column lists and org/branch scoping server-side.
- Global search (`src/lib/services/search.ts`): products/suppliers use escaped
  `ilike` limit 5; orders/transfers/proposals fetch recent 10 org-scoped rows
  and post-filter in JS by branch scope + id/status, slice 5. Never selects all columns.
- Caching: browser-local only for recents (`enterprisepilot.recents.v1`) and
  report date presets (`enterprisepilot.reportPresets.v1`). Permissions and
  balances are never cached client-side; server + RLS remain source of truth.

## Deferred (typecheck-blocked)

`select("*")` replacement at 6 verified sites — changing column lists alters
supabase-js inferred types and cannot be verified without a typecheck run:

- `src/lib/services/proposals.ts:293, 299, 305`
- `src/lib/services/procurement.ts:272, 277, 430`

Replace with explicit lists matching each caller's consumed fields when a
fresh `pnpm run check` can be run, in the same change as the type fix.

## Rate limits (in-memory, per-instance)

`src/lib/rate-limit.ts` — fixed-window limiter. Per-instance only; swap for a
shared store (Redis/DB) before multi-instance production. Export route keys by
IP only when `EP_TRUST_PROXY=1`; otherwise a constant local bucket prevents
spoofed-header evasion/poisoning. AI ask keys by authenticated user id.

## Measurement TODO (operator, on staging)

1. `pnpm run check` exit 0 after latest edits; record timings per route above.
2. Slow-route log review (Supabase dashboard + app logs) for `fn_*` reporting RPCs.
3. Re-run Playwright e2e (9 specs) and add `@axe-core/playwright` baseline → gate.
