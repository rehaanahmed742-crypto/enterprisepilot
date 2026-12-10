# Model Handoff Guide — EnterprisePilot

**Read First:** [AGENTS.md](../AGENTS.md) | [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md) | [PROJECT_STATUS.md](PROJECT_STATUS.md) | [DATABASE_SETUP.md](DATABASE_SETUP.md) | [RELEASE_NOTES.md](RELEASE_NOTES.md)

## Current State

- **Completed:** Stages `01`–`10` and `12` — all 12 migrations applied to `ncjfmyhkakgseianfury` (`20261209000100` … `20261210000700`), admin bootstrapped, 2-org demo seeded, real-DB integration suites and the full Playwright suite pass (see [RELEASE_NOTES](RELEASE_NOTES.md) for latest counts).
- **Implemented (live AI via OpenRouter):** Stage `11` bounded AI Q&A (`/intelligence`, four agents, `BoundedTools` with tool-call budget + redacted logging via `fn_log_agent_run`; live through OpenRouter per DEC-022 with labeled mock retained for tests/fallback) and Stage `13` manual daily review (`/review`, feature-flagged, DEC-016).
- **Prepared:** Stage `14` suites (per-stage RLS/security integration, concurrency suite, 30-case AI eval in labeled mock), Stage `15` GitHub Actions CI (`.github/workflows/ci.yml`), Stage `17` release notes/demo script.
- **Blocked:** Stage `16` staging deployment — no destination/access provided. Localhost (`pnpm run dev`, http://127.0.0.1:3000) is the demo environment.

## Workspace Rules Reminder

- Source of truth: `/home/irfan/Antigravity projects/EnterprisePilot`; runtime copy with deps/secrets: `/home/irfan/.local/share/enterprisepilot-runner` (sync with `pnpm run sync`, never edit the runner copy directly).
- Stop the dev server (`pnpm run stop`) before `pnpm run check`/`build` so `.next/` is never shared.
- Never edit an applied migration; add a follow-up migration instead. Checksum guard in `scripts/db-target.mjs` enforces this.

## Target Database Connectivity (Verified)

- HTTPS API: `https://ncjfmyhkakgseianfury.supabase.co`
- Session pooler (5432): `aws-1-ap-northeast-1.pooler.supabase.com` (`rolbypassrls=true`, `canCreatePublic=true`).

## Applied Migrations

- Stage 05: `20261209000100` tenancy/audit, `20261209000200` private helpers/RLS, `20261209000300` RPCs, `20261209000400` service-role grants
- Stage 06: `20261210000100` inventory (+ `00150` repairs)
- Stage 07: `20261210000200` sales/returns
- Stage 08: `20261210000300` transfers
- Stage 09: `20261210000400` procurement
- Stage 10: `20261210000500` reporting
- Stage 12: `20261210000600` proposals schema/approval, `20261210000700` proposal create/edit/execute

## Exact Next Tasks (in order)

1. Run the full live AI evaluation (30-case, `AI_EVAL_LIVE=1`) + latency checks against the configured OpenRouter provider (DEC-022; server-only key/model already in runner `.env.local`, smoke-verified 2026-12-10). Stage 11/14 completion.
2. Add a dedicated Playwright spec for `/review` (Stage 13 browser evidence).
3. Push to a Git remote so the Stage 15 CI workflow actually executes; optionally enable the gated integration job with isolated dev secrets.
4. Provide a staging destination (Vercel project + separate Supabase project) to unblock Stage 16 deployment and hosted smoke tests.
5. Production release requires separate explicit authorization (Stage 17).

## Restart Instruction

“Read AGENTS.md, PROJECT_STATUS.md, HANDOFF.md, and the current stage specifications. Verify source/runtime state and Git diff. Resume the exact pending task without restarting completed work.”
