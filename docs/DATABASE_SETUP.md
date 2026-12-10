# Database Setup, Migrations, Bootstrap & Synthetic Fixtures — EnterprisePilot

**Related:** [AUTHENTICATION](AUTHENTICATION.md) | [DATABASE](DATABASE.md) | [SECURITY_DESIGN](SECURITY_DESIGN.md) | [LOCAL_DEVELOPMENT](LOCAL_DEVELOPMENT.md) | [STAGE_05_VALIDATION](STAGE_05_VALIDATION.md)

---

## 1. Development Database Policy & Target Safeguards

EnterprisePilot Stage 05 targets an **isolated hosted Supabase Development project** (no local Docker database fallback, no production targets, and no destructive reset/overwrite of existing databases).

Before any migration, bootstrap, seed, or fixture cleanup runs, `scripts/env-loader.mjs` and `scripts/db-target.mjs` verify:

1. `SUPABASE_TARGET_ENV === "development"`.
2. `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`), `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`), and `SUPABASE_DB_URL` are present and not placeholders.
3. Public variables hold only public keys (`sb_publishable_...` or `anon` JWT), and privileged variables hold only privileged keys (`sb_secret_...` or `service_role` JWT); swapped keys are rejected immediately.
4. `SUPABASE_DB_URL` is a non-localhost hosted Postgres URI on session/direct port `5432` (transaction pooler port `6543` is rejected for advisory locks/DDL). On IPv4-only networks the direct `db.<ref>.supabase.co` host (IPv6 AAAA only) is unreachable — use the Dashboard Connect → **Session pooler** (`:5432`) string and copy the host verbatim (`aws-0`/`aws-1` + region are project-specific; the plain `postgres` user form on a pooler host is rejected). A `tenant not found` error before password auth means wrong region/generation **or a Paused project** — confirm the project is Active in the Dashboard before retrying; never brute-force candidate pooler hosts.
5. Project reference in `NEXT_PUBLIC_SUPABASE_URL` matches the project reference in `SUPABASE_DB_URL` (for pooler URLs the ref is read from the `postgres.<ref>` user).
6. For migrations (`pnpm run db:migrate`), the connecting database user has `CREATE` privilege on `public`, `rolbypassrls` (or `rolsuper`) for `SECURITY DEFINER` + `FORCE ROW LEVEL SECURITY` compatibility, no unexpected non-EnterprisePilot tables already exist in `public`, and previously applied migration files have matching SHA-256 checksums in `supabase_migrations.ep_migration_checksums`.
7. `pnpm run db:migrate` acquires PostgreSQL advisory lock `pg_advisory_lock(84290501)` before applying migrations so concurrent migration runs cannot race.

Check target readiness safely without printing secrets:

```bash
cd "/home/irfan/Antigravity projects/EnterprisePilot"
pnpm run db:check
```

---

## 2. Versioned SQL Migrations

Eleven versioned migrations live in `supabase/migrations/`. The four Stage-05 files (`20261209000100..400`) are applied on the hosted project; the seven later files (`20261210000100..700`, Stages 06–10/12) are prepared but **unapplied** — repair and apply each at its stage via `pnpm run db:migrate -- --until=<version>`, never in one blind pass:

1. `20261209000100_stage05_tenancy_and_audit.sql`
   - Creates `private` schema (revoked from `PUBLIC` and `anon`).
   - Creates Stage 05 tables only: `organizations`, `branches`, `user_profiles`, `organization_memberships`, `member_branch_assignments`, `audit_logs`.
   - Enforces composite tenant foreign keys (`(organization_id, id)` -> `(organization_id, membership_id)` / `(organization_id, branch_id)`), role `CHECK` constraints, `pg_timezone_names` validation trigger, `updated_at` triggers, `auth.users` -> `user_profiles` mirror trigger (without ever assigning org/role memberships), and `audit_logs` immutability trigger (`BEFORE UPDATE OR DELETE OR TRUNCATE`).
2. `20261209000200_stage05_private_helpers_and_rls.sql`
   - Implements hardened `SECURITY DEFINER SET search_path = ''` helpers: `private.current_membership()`, `private.has_branch_access(uuid, uuid)`, and `private.shares_organization_with(uuid)`.
   - Revokes all table grants from `PUBLIC`, `anon`, and `authenticated`, then grants `SELECT` only (plus `UPDATE (full_name)` on `user_profiles`) to `authenticated`.
   - Enables and forces RLS (`ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`) on all 6 tables with tenant- and role-scoped policies.
3. `20261209000300_stage05_rpcs.sql`
   - Implements `public.fn_manage_membership(uuid, text, uuid[], boolean)` and `public.fn_upsert_branch(uuid, text, text, boolean)` with `SECURITY DEFINER SET search_path = ''`, explicit `EXECUTE` grants to `authenticated` only, deterministic lock ordering, post-lock caller re-verification, last-active-`org_admin` protection, cross-org `NOT_FOUND` masking, and atomic `audit_logs` writes.

### Applying Migrations

Preview pending migrations (read-only):

```bash
pnpm run db:migrate -- --dry-run
```

Apply pending migrations transactionally to the verified hosted development target:

```bash
pnpm run db:migrate
```

_(Or, if linking via Supabase CLI: `supabase link --project-ref <ref>` followed by `supabase db push --remote`.)_

> **Important Status Note:** Migrations in `supabase/migrations/` are **prepared in source**. Until hosted Supabase Development credentials are configured in `/home/irfan/.local/share/enterprisepilot-runner/.env.local` and `pnpm run db:migrate` completes, they remain **unapplied** remotely.

---

## 3. Controlled Administrator Bootstrap

`scripts/bootstrap-admin.mjs` (`pnpm run db:bootstrap`) establishes the initial Organization Administrator without self-service role assignment, without default passwords in Git/source/logs, and without inserting directly into `auth.*` system tables:

1. Verifies `SUPABASE_TARGET_ENV === "development"` and required `EP_BOOTSTRAP_ADMIN_*` / `EP_BOOTSTRAP_ORG_*` environment variables (password minimum 12 chars, non-placeholder, and `EP_BOOTSTRAP_ORG_SLUG` must not collide with `demo-org-a`, `demo-org-b`, or `ep-test-*`).
2. Calls `supabase.auth.admin.createUser` / `updateUserById` (`email_confirm: true`, `user_metadata.identity_kind = "bootstrap_admin"`), refusing to overwrite or promote unrelated existing accounts that lack matching `identity_kind`.
3. Idempotently ensures the bootstrap organization, initial active branch (`BR-HQ` if none exist), `user_profiles`, and active `org_admin` membership (`organization_memberships`).
4. Records an initial `bootstrap.admin_initialized` entry in `audit_logs`.

Run:

```bash
pnpm run db:bootstrap
```

---

## 4. Synthetic Security Fixtures & Targeted Cleanup

### Persistent Demo Fixtures (`pnpm run db:seed`)

`scripts/seed-fixtures.mjs` idempotently provisions synthetic demo data using `EP_TEST_USER_PASSWORD` from private `.env.local`:

- **Organization A** (`demo-org-a`, `"Northstar Retail Group (Demo)"`, `USD`, `America/New_York`) with 3 branches: `BR-NYC`, `BR-BKN`, `BR-BOS`.
- **Organization B** (`demo-org-b`, `"Beacon Crest Supply (Demo Isolation)"`, `USD`, `America/Chicago`) with 1 branch: `BR-ORD`.
- **11 synthetic accounts** (`@demo.enterprisepilot.test`) covering all 5 roles, single-branch restrictions (`mgr.nyc`, `mgr.bkn`, `sales.nyc`), multi-branch assignment (`sales.multi`), Org B isolation (`admin.orgb`, `sales.orgb`), and separate peer humans (`admin.primary` / `admin.peer`, `proc.primary` / `proc.peer`) for four-eyes approval workflows.

### Disposable Test Fixtures & Targeted Cleanup (`pnpm run db:cleanup`)

- Automated Vitest integration tests (`tests/integration/stage05-security.test.ts`) create isolated namespaces (`ep-test-<runId>-org-a`, `ep-test-<runId>-org-b`, `@ep-test.enterprisepilot.test`) and clean up their own created orgs/users in `afterAll`.
- Manual targeted cleanup:
  - `pnpm run db:cleanup -- --dry-run` inspects matched disposable `ep-test-*` records.
  - `pnpm run db:cleanup` removes **only** `ep-test-%` organizations and `@ep-test.enterprisepilot.test` auth users (`SUPABASE_TARGET_ENV=development` required; never deletes bootstrap admin or unrelated records).
  - `pnpm run db:cleanup -- --include-demo` additionally removes `demo-org-a` / `demo-org-b` and `@demo.enterprisepilot.test` users while still protecting `EP_BOOTSTRAP_ADMIN_EMAIL` and unrelated users.

---

## 5. Private Configuration Instructions (No Secrets in Git or Chat)

Create `/home/irfan/.local/share/enterprisepilot-runner/.env.local` locally on the native `ext4` filesystem (copy from `.env.example` and replace every placeholder with your hosted Supabase Development project values):

```bash
cp "/home/irfan/Antigravity projects/EnterprisePilot/.env.example" \
   /home/irfan/.local/share/enterprisepilot-runner/.env.local
chmod 600 /home/irfan/.local/share/enterprisepilot-runner/.env.local
```

Then run in order from `/home/irfan/Antigravity projects/EnterprisePilot`:

1. `pnpm run db:check`
2. `pnpm run db:migrate`
3. `pnpm run db:bootstrap`
4. `pnpm run db:seed`
5. `pnpm run test:integration`
6. `pnpm run check`
