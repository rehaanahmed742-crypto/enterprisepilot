# Deployment Preparation — EnterprisePilot

**Status:** Prepared only. **No staging or production deployment has been performed.** No Git remote, Vercel project, or hosted destination has been authorized by the user.

## 1. Environment Variable Inventory

| Variable                        | Scope  | Required                  | Purpose                                                       |
| :------------------------------ | :----- | :------------------------ | :------------------------------------------------------------ |
| `NEXT_PUBLIC_SUPABASE_URL`      | public | yes                       | Supabase project URL                                          |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | yes                       | Publishable/anon key only — never a secret key                |
| `SUPABASE_SERVICE_ROLE_KEY`     | server | bootstrap/seed/tests      | Privileged admin API; never `NEXT_PUBLIC_`                    |
| `SUPABASE_DB_URL`               | server | migrations/tests          | Direct session URI, port **5432** (never pooler 6543 for DDL) |
| `SUPABASE_TARGET_ENV`           | server | `development` for dev ops | Fail-closed target guard                                      |
| `EP_BOOTSTRAP_ADMIN_*`          | server | bootstrap                 | Initial org_admin identity/password                           |
| `EP_TEST_USER_PASSWORD`         | server | fixtures/tests            | Synthetic account password                                    |
| `AI_PROVIDER` / `AI_MODEL_ID`   | server | live AI only              | Configured runtime provider (separate from coding assistant)  |
| `OPENROUTER_API_KEY` / `OPENAI_API_KEY` | server | live AI only        | Provider credential per `AI_PROVIDER`; absent ⇒ labeled mock/degraded mode |
| `EP_AI_MOCK`                    | server | no                        | `1` forces labeled mock; automated tests use this             |
| `EP_DAILY_REVIEW_ENABLED`       | server | no                        | `0` disables the manual review endpoint                       |
| `CRON_SECRET`                   | server | optional                  | Reserved for Stage 12/13 scheduled sweep only                 |

Private values live **only** in the internal runner `.env.local` locally and in hosting-platform encrypted environment settings remotely. `.env.example` is the only env file in Git.

## 2. Environment Separation

- **Development:** isolated hosted Supabase Development project; `SUPABASE_TARGET_ENV=development`; synthetic `demo-*` / `ep-test-*` fixtures only.
- **Staging:** separate Supabase project and separate Vercel project; synthetic data only; never point previews at a real business database.
- **Production:** not configured. Requires explicit user authorization and an identified destination.

CI never exposes secrets to untrusted pull requests: `.github/workflows/ci.yml` runs integration tests only on trusted `push` events with `vars.EP_INTEGRATION_ENABLED == 'true'` and a protected `development` environment.

## 3. Migration Ordering

Migrations are applied in ascending filename order by `scripts/db-migrate.mjs` under advisory lock `84290501`, with SHA-256 checksums in `supabase_migrations.ep_migration_checksums`:

1. `20261209000100` — tenancy/identity/membership/audit (Stage 05)
2. `20261209000200` — private helpers, grants, RLS (Stage 05)
3. `20261209000300` — membership/branch RPCs (Stage 05)
4. `20261210000100` — inventory (Stage 06)
5. `20261210000200` — sales/returns (Stage 07)
6. `20261210000300` — transfers (Stage 08)
7. `20261210000400` — procurement (Stage 09)
8. `20261210000500` — reporting (Stage 10)
9. `20261210000600` — proposals schema/approval (Stage 12)
10. `20261210000700` — proposal create/edit/execute (Stage 12)

Previously applied migrations must never be edited; create a follow-up migration instead. A code rollback does **not** reverse an applied migration.

## 4. Health, Logs, Operations

- `GET /api/health` returns only `{status:"ok",service:"enterprisepilot",mode:"liveness"}` with `no-store`. It deliberately makes **no database claim**.
- Protected `/api/*` routes fail closed with `503` when Supabase is unconfigured and `401` when unauthenticated.
- Agent runs are recorded in `agent_runs` with redacted summaries; tool arguments are logged via `BoundedTools.callLog` and must never include secrets.
- Stop local dev server (`pnpm run stop`) before builds/checks that share `.next`.

## 5. Recovery

- **Application rollback:** redeploy the previous known-good commit; do not auto-revert migrations.
- **Database recovery:** restore the isolated project from its Supabase backup point; re-verify `ep_migration_checksums`, then re-apply only missing migrations.
- **Fixture cleanup:** `pnpm run db:cleanup` removes only `ep-test-*` records; `--include-demo` also removes `demo-org-*`. Bootstrap admin and unrelated records are protected.

## 6. Release Checklist (blocked until destinations are identified)

1. Obtain explicit Git repository, Vercel project, and staging database destination.
2. Configure staging-only environment variables and verify target identity via `db:check`.
3. Apply migrations, bootstrap admin, seed synthetic fixtures.
4. Run `check` with 0 skipped Playwright tests and all real DB integration assertions passing.
5. Deploy to staging; run hosted smoke tests (login/logout, RBAC, receiving, sale/return, transfer dispatch/receipt, PO receipt, reports, AI proposal, approval/execution, health/logs).
6. Report the real verified URL. Production release requires a separate explicit authorization.
