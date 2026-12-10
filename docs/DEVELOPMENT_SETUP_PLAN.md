# Development Setup & USB Workflow Plan — EnterprisePilot

**Related:** [LOCAL_DEVELOPMENT](LOCAL_DEVELOPMENT.md) | [ENVIRONMENT](ENVIRONMENT.md) | [DECISIONS](DECISIONS.md) | [AGENTS](../AGENTS.md) | [ARCHITECTURE](ARCHITECTURE.md)

_(Stage 04 local USB/runner setup and Git initialization are now implemented and verified; Supabase hosted dev setup and live AI provider setup remain deferred to Stages 05 and 11.)_

---

## 1. Verified Environment Snapshot (Checked `2026-12-09`)

- **USB Source Path:** `/run/media/irfan/0ADF-7DAE/EnterprisePilot` (`/dev/sda1`, `exfat`, `rw,uid=1000,gid=1000,fmask=0022,dmask=0022,errors=remount-ro`, `24G` free of `60G`).
- **Internal Native `ext4` Runner:** `/home/irfan/.local/share/enterprisepilot-runner` (on `/dev/nvme0n1p6` `/home`, `ext4`, `9.9G` free of `55G` post-install vs. `12G` at Stage 04 entry; marked with `.enterprisepilot-runner-marker`).
- **Host `/` Storage:** `/dev/nvme0n1p1` (`ext4`, `11G` free of `70G` — hosts `/var/lib/docker` and `/storage/.pnpm-store/v11`).
- **Verified Versions:** `git 2.56.1`, `node v26.14.0` (Active LTS), `pnpm 11.7.0`, `npm 12.2.3`, `bun 1.4.2`, `docker 29.10.1`, `next 16.5.1`, `react 19.3.1`, `typescript 5.9.3`, `tailwindcss 4.3.3`, `vitest 5.1.2`, `@playwright/test 1.65.2`.

---

## 2. Implemented `exFAT` / `ext4` One-Way Runner Workflow (`OPEN-001` Resolved)

- **Single Source of Truth:** `/run/media/irfan/0ADF-7DAE/EnterprisePilot` on USB (`exfat`).
- **One-Way Manifest Sync (`scripts/runner.mjs`):**
  - Verifies `/run/media/irfan/0ADF-7DAE` is actively mounted in `/proc/mounts` and source sentinels (`AGENTS.md`, `docs/ROADMAP.md`) exist before syncing.
  - Verifies `/home/irfan/.local/share/enterprisepilot-runner` resides on a native POSIX filesystem (`ext4`), refuses to overwrite unrelated non-empty directories lacking `.enterprisepilot-runner-marker`, and rejects forbidden/overlapping paths.
  - Syncs source files via SHA-256 comparison, preserves `.env.example`, excludes `.git`, `node_modules`, `.next`, `coverage`, `playwright-report`, `test-results`, real `.env*` secrets, and keys, and tracks copied files in `.enterprisepilot-sync-manifest.json` so deleted source files are cleanly removed from the runner without endangering dependencies or secrets.
  - Sets `verifyDepsBeforeRun: false` in `pnpm-workspace.yaml` so running `pnpm run ...` on the USB never triggers automatic `pnpm install` onto `exfat`.
- **Automatic vs. Explicit Sync:** Edits on the USB do **not** sync automatically in the background; run `pnpm run sync` (or `pnpm run dev` / `check` / `build`, which sync first). Detailed operator commands live in [LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md).

---

## 3. Runtime & Package Manager Compatibility (`OPEN-003` Resolved)

Verified against official docs on **`2026-12-09`**:

- `Node.js v26.14.0` (Active LTS "Lithium", EOL April 2029) and `pnpm 11.7.0` (`pnpm-lock.yaml` authoritative lockfile) work cleanly across `next@16.5.1`, `typescript@5.9.3`, `vitest@5.1.2`, and `@playwright/test@1.65.2`.
- `next.config.ts` keeps `@tailwindcss/turbopack` CSS loader config and disables `agentRules: false` and `experimental.agentUpgrade: false` so `next dev` preserves `AGENTS.md` cleanly.

---

## 4. Local Git Initialization (`OPEN-002` Partially Resolved — Local Init Done, Remote Deferred)

- Initialized local repository in `/run/media/irfan/0ADF-7DAE/EnterprisePilot` on branch `main` with repository-local `--local` settings (`core.filemode=false`, `core.symlinks=false`, `core.ignorecase=true`) and `.gitignore` excluding `node_modules/`, `.next/`, `coverage/`, `playwright-report/`, `test-results/`, and real `.env*` files while keeping `.env.example` eligible.
- **No remote created, no automatic commits, and no push performed.** Configuring an off-USB private Git backup remote remains a future user-authorized action.

---

## 5. Deferred Integrations (`OPEN-004`)

- **Supabase (Deferred to Stage 05):** Hosted Supabase Development project remains the documented default (avoiding multi-GB Docker containers on `/` which has `11G` free); account/project creation and credentials are deferred until Stage 05.
- **Live AI Provider (Deferred to Stage 11):** Runtime AI configuration remains optional and deferred until Stage 11 (`src/lib/ai/provider.ts` will keep provider selection configurable and independent of developer coding assistants per `DEC-003`).

---

## 6. Verified Official Documentation Sources (Checked `2026-12-09`)

1. Node.js Release & LTS Schedule (`nodejs.org`): `https://nodejs.org/en/about/previous-releases`
2. Next.js System Requirements (`nextjs.org`): `https://nextjs.org/docs/app/getting-started/installation#system-requirements`
3. Next.js `distDir` Reference (`nextjs.org`): `https://nextjs.org/docs/app/api-reference/config/next-config-js/distDir`
4. Next.js `proxy.ts` Convention (`nextjs.org`): `https://nextjs.org/docs/app/building-your-application/routing/proxy`
5. Supabase SSR for Next.js (`supabase.com`): `https://supabase.com/docs/guides/auth/server-side-rendering/nextjs`
6. Supabase Local Development (`supabase.com`): `https://supabase.com/docs/guides/local-development`
7. Vercel AI SDK `customProvider` (`ai-sdk.dev`): `https://ai-sdk.dev/docs/reference/ai-sdk-core/custom-provider`
8. pnpm Settings (`pnpm.io`): `https://pnpm.io/settings`
9. npm `bin-links` Config (`docs.npmjs.com`): `https://docs.npmjs.com/cli/v11/using-npm/config/`
10. Vitest Guide (`vitest.dev`): `https://vitest.dev/guide/`
11. Playwright Intro (`playwright.dev`): `https://playwright.dev/docs/intro`
12. Git `core.filemode` (`git-scm.com`): `https://git-scm.com/docs/git-config#Documentation/git-config.txt-corefileMode`
