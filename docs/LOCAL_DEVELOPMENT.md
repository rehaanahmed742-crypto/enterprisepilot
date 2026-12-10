# Local Development Guide — EnterprisePilot

**Related:** [README](../README.md) | [AGENTS](../AGENTS.md) | [ENVIRONMENT](ENVIRONMENT.md) | [DATABASE_SETUP](DATABASE_SETUP.md) | [AUTHENTICATION](AUTHENTICATION.md) | [HANDOFF](HANDOFF.md)

---

## 1. Source vs. Execution Directories

| Role                                                     | Exact Path                                         | Filesystem          | What Belongs Here                                                                                             |
| :------------------------------------------------------- | :------------------------------------------------- | :------------------ | :------------------------------------------------------------------------------------------------------------ |
| **Authoritative Editable Source** _(open & edit here)_   | `/home/irfan/Antigravity projects/EnterprisePilot` | `ext4` (`/storage`) | `src/`, `supabase/`, `docs/`, `scripts/`, `tests/`, `package.json`, `pnpm-lock.yaml`, `.env.example`, `.git/` |
| **Internal Runtime Workspace** _(executes app & builds)_ | `/home/irfan/.local/share/enterprisepilot-runner`  | `ext4` (`/home`)    | Synced source copy, `node_modules/`, `.next/`, `test-results/`, `playwright-report/`, private `.env.local`    |

**Important Rules:**

- **Always open and edit files in `/home/irfan/Antigravity projects/EnterprisePilot`.** Never edit code inside `/home/irfan/.local/share/enterprisepilot-runner` directly—one-way sync overwrites tracked source files from the source workspace.
- **Updates are NOT automatic.** Edits saved in source require running `pnpm run sync` (or starting `pnpm run dev` / `pnpm run check` / `pnpm run build`, which automatically run `sync` first).
- **Runtime Secrets (Stage 05 & Stage 11):** Store real `.env.local` secrets **only** inside `/home/irfan/.local/share/enterprisepilot-runner/.env.local`. Never commit them to Git.

---

## 2. Verified Commands (Run From `/home/irfan/Antigravity projects/EnterprisePilot`)

> Because `pnpm-workspace.yaml` sets `verifyDepsBeforeRun: false`, running `pnpm run <script>` on the USB invokes `scripts/runner.mjs` safely without attempting to install `node_modules` onto `exfat`.

| Command                     | Behavior                                                                                                                                                                                        |
| :-------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run status`           | Verifies USB mount, source/runner paths, marker, and sync manifest.                                                                                                                             |
| `pnpm run sync`             | Runs one-way manifest-tracked sync from USB → `ext4` runner (propagating new/edited/deleted source files while preserving `node_modules/`, `.next/`, `.env.local`, and reports).                |
| `pnpm run dev`              | Runs `sync`, selects `127.0.0.1:3000` (or next free port in `3000–3019`), and starts Next.js dev server in foreground inside the runner.                                                        |
| `pnpm run dev --detach`     | Same as `pnpm run dev`, running detached in background and recording PID in `.enterprisepilot-dev.pid`.                                                                                         |
| `pnpm run stop`             | Stops the tracked EnterprisePilot dev server (`SIGTERM` to recorded process group) and clears `.enterprisepilot-dev.pid`.                                                                       |
| `pnpm run build`            | Runs `sync`, then runs `next build` inside the `ext4` runner.                                                                                                                                   |
| `pnpm run test:unit`        | Runs `sync`, then runs Vitest unit tests (`tests/unit/*.test.ts`).                                                                                                                              |
| `pnpm run test:integration` | Runs `sync`, loads `.env.local` inside the runner, and executes real Supabase DB/RLS tests (`tests/integration/*.test.ts`). Fails explicitly nonzero if hosted Supabase credentials are absent. |
| `pnpm run test:e2e`         | Runs `sync`, loads `.env.local` inside the runner, and executes Playwright browser checks against `next start`.                                                                                 |
| `pnpm run check`            | Runs `sync`, then runs ESLint, Prettier, TypeScript, unit tests, integration tests (if configured—otherwise logs explicit unexecuted notice), `next build`, and Playwright.                     |
| `pnpm run deps:install`     | Syncs USB → runner, runs `pnpm --dir <runner> install`, copies updated `package.json` & `pnpm-lock.yaml` back to USB, and verifies SHA-256 parity.                                              |
| `pnpm run db:check`         | Safely verifies hosted Supabase Development target without printing secrets or mutating data.                                                                                                   |
| `pnpm run db:migrate`       | Verifies target and applies pending `supabase/migrations/*.sql` files transactionally.                                                                                                          |
| `pnpm run db:bootstrap`     | Establishes initial `org_admin` via Supabase Admin API (`EP_BOOTSTRAP_ADMIN_*`).                                                                                                                |
| `pnpm run db:seed`          | Provisions synthetic Organization A (3 branches) and Organization B (1 branch) demo fixtures (`EP_TEST_USER_PASSWORD`).                                                                         |
| `pnpm run db:cleanup`       | Removes targeted disposable `ep-test-*` test fixtures (add `-- --include-demo` to also clear `demo-org-*` fixtures without deleting bootstrap admin or unrelated records).                      |

---

## 3. Viewing Changes in the Browser

1. Stop any conflicting `next build` / `check` process, then start the local preview server from `/home/irfan/Antigravity projects/EnterprisePilot`:
   ```bash
   pnpm run dev --detach
   ```
2. Open the printed localhost URL (typically `http://127.0.0.1:3000`).
3. Always run `pnpm run stop` before running `pnpm run check` or `pnpm run build` so `.next/` is not shared concurrently.

---

## 4. Managing Dependencies & Lockfiles

- Never run `pnpm install` directly onto the USB without `--dir` / `runner.mjs`.
- To add or update dependencies cleanly:
  1. Edit `package.json` on the USB.
  2. Run `pnpm run deps:install` from `/home/irfan/Antigravity projects/EnterprisePilot`.
- Do not copy `node_modules/`, `.next/`, `playwright-report/`, `test-results/`, or `.env.local` to the USB.

---

## 5. Resuming Across Model Switches

When switching AI coding assistants:

1. Verify `/home/irfan/Antigravity projects/EnterprisePilot` and `/home/irfan/.local/share/enterprisepilot-runner` are intact.
2. Direct the incoming assistant to read `AGENTS.md`, `docs/PROJECT_STATUS.md`, `docs/HANDOFF.md`, `docs/DATABASE_SETUP.md`, and `docs/STAGE_05_VALIDATION.md`.
3. Run `pnpm run status` and `git status` inside `/home/irfan/Antigravity projects/EnterprisePilot` before resuming.

---

## 6. Current Stage Implementation Boundary (Stage 05 — Partial)

- **Implemented locally:**
  - `@supabase/ssr` browser/server/proxy clients, `src/proxy.ts`, server-side `getUser()` + live membership/branch scope validation, safe redirect sanitization (`sanitizeRedirectPath`), login/logout/branch-context Server Actions, fail-closed setup-required `/login` state, protected 9-route `AppShell` with role-scoped route guards, and `/settings` org/branch/membership view (`org_admin`).
  - Prepared SQL migrations (`supabase/migrations/20261209000100..300`), target preflight (`db:check`), migration runner (`db:migrate`), admin bootstrap (`db:bootstrap`), synthetic fixtures (`db:seed`, `db:cleanup`), unit tests (`13` passed), and real DB security integration suite (`tests/integration/stage05-security.test.ts`).
- **Pending external hosted Supabase configuration:**
  - Applying migrations to the hosted Supabase Development target (`db:migrate`), running bootstrap/seed (`db:bootstrap`, `db:seed`), running real DB isolation/RLS tests (`test:integration`), and running authenticated Playwright tests.
- **Deferred to Stages 06–17:**
  - Inventory/sales/transfer/procurement/reporting tables & workflows, AI agents, proposals, and deployment.
