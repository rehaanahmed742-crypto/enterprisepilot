# Runbook — EnterprisePilot deployment & operations

Status: procedures defined 2026-12-10. **No staging/production deployment has
been performed.** Items marked OPERATOR require human-supplied inputs; do not
invent destinations, remotes, or credentials.

## Environments

- Local/dev: runner workflow (`pnpm run sync/dev/status/check` in the repo root;
  authoritative source dir confirmed via `pnpm run status`). Stop dev before
  `check`/`build` (shared `.next/`).
- Staging: OPERATOR — separate Supabase project + synthetic data only. Never
  point staging at the production database.
- Production: OPERATOR — custom domain, HTTPS, env separation.

## Release checklist

1. `pnpm run db:check` — confirm applied/pending/modified migrations (13 files on disk).
2. If pending: `pnpm run db:migrate`, then `db:bootstrap`/`db:seed` (dev/staging only).
3. Fresh `pnpm run check` exit 0 **after latest edit** (lint, format check,
   typecheck, unit, build). Never claim green without this run.
4. `pnpm run test:integration` (isolated dev DB secrets) and `pnpm run test:e2e`.
5. Grep audits: no developer/roadmap/privileged-key strings in `src/app` +
   `src/components`; revenue never labelled profit (only "not profit" disclaimers).
6. Update `PROJECT_STATUS.md` (root ledger) first; footer % follows the ledger.

## Health, monitoring, backups

- Health: `/api/health` route exists; wire uptime monitoring to it (OPERATOR).
- Error tracking/logs/alerts: OPERATOR — choose provider, server-only keys.
- Backups: Supabase PITR/backup schedule (OPERATOR) + **restore drill** on a
  scratch project before first production release; record date/outcome here.
- Secret rotation: rotate Supabase service keys, AI provider key, and session
  secrets on suspicion of leak and at least quarterly; keys live server-side
  only, never in Git/client bundles/logs.

## Rollback

- App: redeploy previous build artifact; DB migrations are forward-only —
  write a follow-up migration, never edit an applied one.
- Data: restore from backup/PITR to a new project, verify ledger balances vs
  physical stock, then cut over deliberately. Rehearse on staging first.

## Live AI (when configured)

- Server-only env: provider + model id + API key (OPERATOR supplies). Mock mode
  is labelled `[MOCK — NO LIVE MODEL]`; degraded mode `[DEGRADED — PROVIDER
  UNAVAILABLE]`; both keep core operations unaffected.
- Measure accuracy/latency/cost from `agent_runs` (prompt/completion tokens,
  duration ms now logged) against `tests/evals/ai-eval-cases.ts` (30 cases).
- Humans approve every AI-created transfer/purchase order; application code
  enforces approval — the model only proposes.
