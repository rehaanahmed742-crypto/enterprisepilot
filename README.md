# EnterprisePilot

**Multi-Agent AI for Multi-Branch Inventory, Procurement, and Sales Intelligence.**

> **Current Stage:** `06. Inventory management and stock ledger` (Stages `01`–`05` **Complete** — hosted Supabase Development target `ncjfmyhkakgseianfury` configured and verified via `db:migrate`, `db:bootstrap`, `db:seed`, `4/4` real DB RLS integration tests, `33/33` unit tests, and `15/15` Playwright E2E checks). See [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

---

## Project Purpose

EnterprisePilot provides multi-branch operational visibility and controlled AI assistance for inventory tracking, sales and returns, inter-branch stock transfers, internal supplier procurement, and cross-branch performance comparisons—built with strict organization isolation, deterministic financial/stock ledgers, and human-approved AI proposals.

## Stack Status

- **Scaffolded & Verified in Stage 04:** Next.js `16.5.1` (App Router, Turbopack), React `19.3.1`, TypeScript `5.9.3` (strict), Tailwind CSS `4.3.3`, shadcn/ui (`base-nova` / `@base-ui/react`), ESLint `10.16.0`, Prettier `3.10.2`, Vitest `5.1.2`, and Playwright `1.65.2`.
- **Prepared in Stage 05 (Pending Hosted Supabase Dev Credentials):** `@supabase/ssr@0.12.7`, `@supabase/supabase-js@2.120.0`, `zod@4.6.7`, `postgres@4.3.0`, Next.js `src/proxy.ts`, server-side auth/membership/branch guards, prepared SQL migrations (`supabase/migrations/20261209000100..300`), controlled admin bootstrap (`db:bootstrap`), synthetic security fixtures (`db:seed` / `db:cleanup`), and real PostgreSQL RLS integration tests (`test:integration`).
- **Deferred to Future Stages:** Inventory/sales/transfer/procurement/reporting tables (Stages 06–10), Vercel AI SDK & configurable LLM provider (Stage 11), Proposals & Daily Review (Stages 12–13), CI/CD & Vercel deployment (Stages 15–17).

## Verified Local Setup & Commands

Source code lives at `/home/irfan/Antigravity projects/EnterprisePilot` (recovered from the internal runner after the external USB drive failed), while dependencies, private `.env.local`, and builds execute inside `/home/irfan/.local/share/enterprisepilot-runner`. See [docs/LOCAL_DEVELOPMENT.md](docs/LOCAL_DEVELOPMENT.md) and [docs/DATABASE_SETUP.md](docs/DATABASE_SETUP.md) for the complete workflow.

Run from `/home/irfan/Antigravity projects/EnterprisePilot`:

```bash
| `pnpm run status` | Verify source/runner paths, runner marker, and sync manifest |
| `pnpm run sync` | One-way source sync from workspace -> internal runner |
pnpm run dev               # Sync and start localhost Next.js server
pnpm run stop              # Stop tracked localhost server cleanly
pnpm run build             # Sync and run production Next.js build in runner
pnpm run test:unit         # Sync and run unit tests (Vitest)
pnpm run test:integration  # Sync and run real Supabase DB/RLS tests (fails if unconfigured)
pnpm run test:e2e          # Sync and run Playwright browser tests
pnpm run check             # Sync and run lint, format, typecheck, unit, build, E2E (+ integration if configured)
pnpm run db:check          # Inspect hosted Supabase dev target safely without printing secrets
pnpm run db:migrate        # Apply prepared supabase/migrations/*.sql to verified dev target
pnpm run db:bootstrap      # Create/verify initial org_admin via Supabase Admin API
pnpm run db:seed           # Provision synthetic Org A (3 branches) + Org B (1 branch) demo fixtures
pnpm run db:cleanup        # Remove targeted disposable ep-test-* fixtures safely
```

## Project Documentation

| Document                                                               | Purpose                                                                                   |
| :--------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| [AGENTS.md](AGENTS.md)                                                 | Shared engineering, USB safety, and model-switching rules                                 |
| [docs/LOCAL_DEVELOPMENT.md](docs/LOCAL_DEVELOPMENT.md)                 | Daily USB/runner workflow, exact commands, and safe ejection steps                        |
| [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md)                       | Stage 05 Supabase SSR session lifecycle, role/branch enforcement, and route guards        |
| [docs/DATABASE_SETUP.md](docs/DATABASE_SETUP.md)                       | Target verification, prepared Stage 05 migrations, bootstrap, and synthetic fixtures      |
| [docs/STAGE_05_VALIDATION.md](docs/STAGE_05_VALIDATION.md)             | Stage 05 verification log (passing, failing, and unexecuted checks)                       |
| [docs/PROJECT_BRIEF.md](docs/PROJECT_BRIEF.md)                         | Initial brief: users, problem statement, scope, exclusions, and assumptions               |
| [docs/ENVIRONMENT.md](docs/ENVIRONMENT.md)                             | Verified OS, USB path/filesystem (`exfat`), disk space, and tool versions                 |
| [docs/ROADMAP.md](docs/ROADMAP.md)                                     | Full 17-stage numbered implementation checklist                                           |
| [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md)                       | Current stage, completed/unfinished work, blockers, and next action                       |
| [docs/DECISIONS.md](docs/DECISIONS.md)                                 | Verified facts vs. accepted decisions, stack choices, and open items                      |
| [docs/HANDOFF.md](docs/HANDOFF.md)                                     | Compact restart guide for resuming across model switches                                  |
| [docs/PRD.md](docs/PRD.md)                                             | Product requirements, MVP vs. later scope, exclusions, and success criteria               |
| [docs/PERMISSIONS.md](docs/PERMISSIONS.md)                             | 5-role permission matrix, 3-layer enforcement, and self-approval policy                   |
| [docs/USER_STORIES.md](docs/USER_STORIES.md)                           | 17 MVP user stories (`AUTH-001`–`OPS-001`) with priorities and failure cases              |
| [docs/BUSINESS_RULES.md](docs/BUSINESS_RULES.md)                       | 41 deterministic domain rules for ledger, sales, transfers, procurement, reports, and AI  |
| [docs/ACCEPTANCE_CRITERIA.md](docs/ACCEPTANCE_CRITERIA.md)             | 29 testable Given/When/Then criteria including all 15 critical cases                      |
| [docs/QUALITY_TARGETS.md](docs/QUALITY_TARGETS.md)                     | Proposed quality/performance targets and 7-step flagship demo spec                        |
| [docs/REQUIREMENTS_TRACEABILITY.md](docs/REQUIREMENTS_TRACEABILITY.md) | End-to-end traceability matrix from stories to rules, criteria, design, and stages        |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)                           | Modular monolith boundaries, sequence diagrams, RPC transaction ownership, folder layout  |
| [docs/DATABASE.md](docs/DATABASE.md)                                   | 22-table PostgreSQL schema, composite tenant FKs, ledger projection, lock ordering, ERD   |
| [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md)                     | Identity checks, revoked direct writes, `private.*` RLS helpers, `SECURITY DEFINER` RPCs  |
| [docs/WORKFLOWS.md](docs/WORKFLOWS.md)                                 | Formal state machines, Mermaid diagrams, concurrency rules, and recovery paths            |
| [docs/API_CONTRACTS.md](docs/API_CONTRACTS.md)                         | Server Action vs. Route Handler contracts, idempotency concurrency, 6 RPC pseudocodes     |
| [docs/AI_DESIGN.md](docs/AI_DESIGN.md)                                 | Four bounded agents, Vercel AI SDK adapter, SHA-256 canonicalization, provenance & safety |
| [docs/DEVELOPMENT_SETUP_PLAN.md](docs/DEVELOPMENT_SETUP_PLAN.md)       | `exfat` runtime analysis, one-way `ext4` runner plan, Node 26 LTS & official doc checks   |
| [docs/ARCHITECTURE_REVIEW.md](docs/ARCHITECTURE_REVIEW.md)             | 10 critical failure/concurrency/security/USB walkthroughs & Stage 03 review               |
