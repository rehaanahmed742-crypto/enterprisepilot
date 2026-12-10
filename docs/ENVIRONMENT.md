# Environment Inventory & Limitations

**Related:** [AGENTS](../AGENTS.md) | [LOCAL_DEVELOPMENT](LOCAL_DEVELOPMENT.md) | [DATABASE_SETUP](DATABASE_SETUP.md) | [DECISIONS](DECISIONS.md) | [PROJECT_STATUS](PROJECT_STATUS.md)

> **Security Note:** This file records verified machine/workspace facts only. Never write credentials, API keys, tokens, or secrets here.

---

## 1. Operating System & Host Context

- **Operating System / Kernel:** `Linux Archlinux 7.3.7-arch1-1 #1 SMP PREEMPT_DYNAMIC Fri, 04 Dec 2026 16:41:30 +0000 x86_64 GNU/Linux`
- **Session Default Working Directory:** `/home/irfan/Antigravity projects` (symlink to `/storage/Projects/Antigravity projects` on internal NVMe `/dev/nvme0n1p1`, `ext4`, `70G` total / `56G` used / `11G` available, `85%` used; **not** the EnterprisePilot source folder).
- **Internal Runner Partition:** `/home` (`/dev/nvme0n1p6`, `ext4`, `55G` total / `42G` used / `9.9G` available, `81%` used) hosts `/home/irfan/.local/share/enterprisepilot-runner` and Playwright's `/home/irfan/.cache/ms-playwright`.

## 2. Verified USB Source & Internal Runner Workspaces

- **Authoritative Local Source Folder (Relocated 2026-12-09):** `/home/irfan/Antigravity projects/EnterprisePilot` (resolves via symlinked parent to `/storage/Projects/Antigravity projects/EnterprisePilot` on `/dev/nvme0n1p1`, `ext4`, `14G` available of `70G`). _(Relocated with user confirmation after the original external USB drive `/run/media/irfan/0ADF-7DAE` was deleted/burned during Stage 06.)_
- **Local Git Status:** Re-initialized on branch `main` at `/home/irfan/Antigravity projects/EnterprisePilot` with `.gitignore`, zero remotes configured, and no automated commits/pushes. (Original USB `.git` commit history was lost with the USB drive.)
- **Dedicated Internal Runtime Workspace (`ext4`):** `/home/irfan/.local/share/enterprisepilot-runner`
  - Identified by `.enterprisepilot-runner-marker` (`project: "EnterprisePilot"`).
  - Updated via one-way manifest-tracked sync (`scripts/runner.mjs`) from the USB source; holds `node_modules/`, `.next/`, `test-results/`, `playwright-report/`, and private `.env.local` (present with Supabase + OpenRouter AI vars; record names only, never values).

## 3. Verified Installed Tools & Stage 05 Application Dependencies

### Host Tools

| Tool       | Version    | Path                               | Notes                                                                                                                                |
| :--------- | :--------- | :--------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------- |
| `git`      | `2.56.1`   | `/usr/bin/git`                     | Local repo initialized on USB (`main`)                                                                                               |
| `node`     | `v26.14.0` | `/usr/bin/node`                    | Active LTS ("Lithium"); verified compatible                                                                                          |
| `pnpm`     | `11.7.0`   | `/home/irfan/.npm-global/bin/pnpm` | Store: `/storage/.pnpm-store/v11`; `verifyDepsBeforeRun: false` in `pnpm-workspace.yaml`                                             |
| `npm`      | `12.2.3`   | `/usr/bin/npm`                     | Cache: `/home/irfan/.npm` (not used for project lockfile)                                                                            |
| `bun`      | `1.4.2`    | `/home/irfan/.local/bin/bun`       | Installed on host                                                                                                                    |
| `docker`   | `29.10.1`  | `/usr/bin/docker`                  | Desktop Linux CLI context (not used for DB per Stage 05 hosted policy)                                                               |
| `supabase` | —          | —                                  | Not installed globally; Stage 05 uses `postgres` + `@supabase/supabase-js` Admin API (`supabase/migrations/` remains CLI-compatible) |

### Installed Application Dependencies (Inside `/home/irfan/.local/share/enterprisepilot-runner/node_modules`)

- **Runtime:** `next@16.5.1`, `react@19.3.1`, `react-dom@19.3.1`, `@supabase/ssr@0.12.7`, `@supabase/supabase-js@2.120.0`, `zod@4.6.7`, `@base-ui/react@1.9.0`, `lucide-react@1.89.0`, `class-variance-authority@0.7.1`, `cn@0.5.2`, `shadcn@4.24.1`, `tw-animate-css@1.4.0`
- **Tooling / DevDependencies:** `typescript@5.9.3`, `tailwindcss@4.3.3`, `@tailwindcss/turbopack@4.3.3`, `eslint@10.16.0`, `eslint-config-next@16.5.1`, `prettier@3.10.2`, `vitest@5.1.2`, `@playwright/test@1.65.2`, `postgres@4.3.0`, `@types/node@26.6.11`, `@types/react@19.3.3`, `@types/react-dom@19.3.0`
- **Playwright Browser Cache (Off-USB):** `/home/irfan/.cache/ms-playwright/chromium_headless_shell-1255` (`159.0.8154.6`) + `ffmpeg-1013`.

## 4. Environment Limitations & Active Controls

1. **`exfat` Constraints:** No symlinks/hardlinks, fixed `0755` permissions (`fmask=0022,dmask=0022`), case-insensitivity, and slower USB I/O (`errors=remount-ro`). Mitigated by keeping `node_modules/`, `.next/`, Playwright caches/reports, and `.env.local` strictly on `ext4`, configuring `forceConsistentCasingInFileNames: true` in `tsconfig.json`, and using `--local` `exfat` Git settings.
2. **Next.js 16 `agentRules` / `AGENTS.md` Safeguard & `src/proxy.ts`:** `next.config.ts` sets `agentRules: false` and `experimental.agentUpgrade: false` so `next dev` preserves `AGENTS.md`. Because the app uses `src/app/`, Next.js 16 resolves `src/proxy.ts` (verified in `next build` `ƒ Proxy (Middleware)`).
3. **ESLint 10 Peer Warning:** Upstream `eslint-config-next@16.5.1` pulls `eslint@10.16.0`, while sub-plugins still declare `eslint <= 9` peer ranges in `pnpm peers check`; `eslint .` runs with 0 errors and 0 warnings.
4. **Hosted Supabase Target Pending Configuration:** `/home/irfan/.local/share/enterprisepilot-runner/.env.local` does not exist yet; remote migrations (`db:migrate`), bootstrap (`db:bootstrap`), demo fixtures (`db:seed`), real DB integration tests (`test:integration`), and authenticated browser tests remain unexecuted until configured.
5. **Relocation Integrity:** Always edit inside `/home/irfan/Antigravity projects/EnterprisePilot` and sync via `scripts/runner.mjs`; keep `.env.local`, `node_modules/`, and `.next/` strictly inside `/home/irfan/.local/share/enterprisepilot-runner`.
