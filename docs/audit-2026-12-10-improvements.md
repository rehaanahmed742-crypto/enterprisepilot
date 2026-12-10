# EnterprisePilot — Prioritized Improvement Plan

Root: `/storage/Projects/Antigravity projects/EnterprisePilot` (paths below are relative to it). Evidence is the two login screenshots actually viewed, source under `src/`, and `PROJECT_STATUS.md`. No authenticated page was captured this run, and no judge-output artifact exists in the repo — numeric judge scores from the prior draft are therefore dropped; priorities are stated with rationale instead.

## 1. Executive verdict

Do not expose EnterprisePilot to a pilot or demo until (a) developer/roadmap copy and the privileged-key guidance are stripped from end-user UI, and (b) the per-stage repair → apply → verify path has run so the authenticated product is actually verifiable. Half-wired `dark:` classes are **not** a ship-stopper on current evidence (likely dead code, see P1-4) — pending a compiled-CSS check they are cleanup, not a blocker. No authenticated screenshot exists, Stages 06–10/12 migrations are prepared but unapplied, and sections below that judge authenticated screens are accordingly source-derived and unverified visually.

Login presence, font loading, and generic shadcn styling are real but P2 polish; provisioned daily users are not blocked by them.

## 2. Screenshot inventory

Directory: `docs/audit-screenshots-2026-12-10`
Audit spec: `tests/e2e/audit-capture.spec.ts` (signs in as `admin.primary@demo.enterprisepilot.test` via `EP_TEST_USER_PASSWORD`; planned: invalid-login + 10 routes `/`, `/inventory`, `/sales`, `/transfers`, `/procurement`, `/approvals`, `/intelligence`, `/activity`, `/review`, `/settings` + dark + mobile into 04/10–21).

| File | Page | State |
|---|---|---|
| `01-login-desktop.png` | `/login` desktop | Present — viewed. Lone centred `max-w-md` Card (~70% empty viewport), no shadow, system-sans fallback, footer leaks “PostgreSQL RLS” |
| `02-login-mobile.png` | `/login` mobile | Present — viewed. Same card dead-centre with large voids above/below; 36px input below 44px touch guideline |
| `03-root-redirect-desktop.png` | `/` → redirect | Present but md5-identical to `01` (`ae95eb536453b3f569c5771ac7ad54aa` both) — same login render, not independent evidence |
| `04-login-invalid-attempt.png` | `/login` invalid credentials | Missing — not captured in this run; error-state/enumeration behaviour therefore unaudited visually (see P0-1/P0-2) |
| `10-overview.png` … `19-settings.png` | `/`, `/inventory`, `/sales`, `/transfers`, `/procurement`, `/approvals`, `/intelligence`, `/activity`, `/review`, `/settings` | Missing — “execution blocked” for every route |
| `20-overview-dark.png`, `21-overview-mobile.png` | Overview dark / mobile | Missing — dark-mode and mobile-shell claims below are source-derived, unverified visually |

Capture blockers: `PLAYWRIGHT_PORT=3101 node scripts/runner.mjs exec pnpm exec playwright test tests/e2e/audit-capture.spec.ts --project=chromium-desktop` denied by auto-mode classifier `[Code from External]`; server unreachable at check time (`curl http://127.0.0.1:3100/login` → `000`), which disagrees with the ledger's “live `/login` 200 after the sign-in fix” claim — reconcile before trusting either (see P1-8).

Ledger context (`PROJECT_STATUS.md`, 60/105 = 57%): Stage 05 auth verified (20/20); Stages 06–10 migrations prepared, unapplied, half credit (10/20); Stage 12 schema/RPCs unapplied (5/10); Stage 11 AI mock-only (5/10); Stage 13 review UI written (5/10); Stage 14 evals unexecuted (2.5/5); Stage 15 CI written (2.5/5); **error-fix pass suspended at half credit (5/10) pending a fresh `pnpm run check` exit 0**; **sign-in diagnosis fix at half credit (2.5/5) pending operator-run `db:bootstrap`/`db:seed` + fresh `check`**; Stage 16 deployment not done (0/5); Stage 17 release notes half credit (2.5/5). The last two suspended rows gate any “verified” claim and are explicit exit criteria in P0-2.

## 3. Prioritized items

### P0 — Ship-stoppers (fix before any pilot/demo exposure)

#### P0-1. Strip developer/roadmap copy and privileged-key disclosure from end-user UI

- **Evidence:** `src/components/auth/login-form.tsx:157-162` footer “enforced server-side and in PostgreSQL RLS” (visible verbatim in `01`/`02`); `login-form.tsx:75-77` setup-required alert prints “…service_role key rejected… Configure the public anon or sb_publishable_ key instead.” — this guidance, not the key names, is the real leak: `src/lib/supabase/config.ts:65` types `missingKeys` as only `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`, which are public-by-design and low sensitivity. `src/app/(app)/page.tsx` badges/cards render “Stages 06–13”, “Foundation active”, and — missed by the prior draft — `page.tsx:147` renders `HealthCheckPanel` (`src/components/shell/health-check-panel.tsx`), a user-facing “Check /api/health” liveness tool between the readiness cards and the module grid. `src/components/shell/module-empty-state.tsx` renders `item.plannedStage` badges (`:37,:57,:68,:80`), and the prior draft missed two more renders: `page.tsx:169` badge `{item.plannedStage}` and `navigation.ts:31` `disabledActionLabel` “Operational modules activate in Stages 06–13” rendered through `module-empty-state.tsx`.
- **Rationale (no scores — no judge artifact in repo):** cheapest fix on the list, and the only copy item with security-disclosure risk (aids recon, invites misconfiguration). The Overview hierarchy is badges → heading → emerald security banner → readiness cards → **HealthCheckPanel** → uniform 4-column module grid.
- **Fix:**
  - Rewrite login footer to user language (“Provisioned by your organization administrator · Need access? Contact your admin”).
  - Replace the setup-required alert with a **production-generic message gated on `NODE_ENV`** (“Sign-in is not configured. Contact your administrator.”) — not a `<details>` around key names; keep the detailed `missingKeys`/key-kind diagnostics server-side/dev-only. Do not print key-classification guidance in production.
  - Remove `plannedStage` and `disabledActionLabel` from all user-facing badges/cards/buttons (keep them in `navigation.ts` metadata only); replace ModuleEmptyState copy with a genuine empty state (icon, “Nothing here yet”, first action).
  - Remove `HealthCheckPanel` from Overview or move it to an admin/status route — it is a dev liveness tool, not operator UI.
  - Close with a **grep-zero audit** over rendered copy (`src/app`, `src/components`) for `PostgreSQL RLS|Stages 0|service_role|plannedStage|/api/health` — zero hits in user-facing strings is the acceptance test.
- **Files:** `src/components/auth/login-form.tsx`, `src/lib/supabase/config.ts` (diagnostics stay server-side), `src/app/(app)/page.tsx`, `src/components/shell/module-empty-state.tsx`, `src/components/shell/health-check-panel.tsx`, `src/lib/navigation.ts`.
- **Invalid-login check (same item):** capture planned `04-login-invalid-attempt.png` once P0-2 unblocks, and verify `src/lib/auth/sign-in-error.ts` behaviour visually — source maps `invalid_credentials` to one generic message (`GENERIC_SIGN_IN_ERROR`, :26-27) so unknown-email and wrong-password stay indistinguishable (anti-enumeration); confirm the rendered alert matches and leaks no provider detail.
- **Effort:** S

#### P0-2. Unblock verification: per-stage repair → apply → verify, prerequisites first

- **Evidence:** capture report `ok:false`; Stages 06–10 + 12 migrations unapplied per ledger, with **“audit repairs pending BEFORE each stage”** and defects cataloged; error-fix and sign-in-fix ledger rows suspended at half credit (see §2). Bulk-applying unrepaired migrations is not an S–M permission task.
- **Rationale:** every authenticated-screen judgment in this plan is unverified until captures exist; this item is the gate for P1-1/P1-2, not a parallel task.
- **Fix (in order, per stage — no bulk apply):**
  1. Fresh `pnpm run check` exit 0 (restores error-fix row to full credit).
  2. Operator-run `db:bootstrap` / `db:seed` (credential-adjacent; harness-denied in the prior run) + fresh `check` (restores sign-in-fix row; proves a live sign-in as `admin.primary@demo.enterprisepilot.test`).
  3. For each of Stages 06, 07, 08, 09, 10, 12 in order: apply that stage's cataloged audit repairs → apply its migration → run its verification (unit/integration + its e2e spec, see §5) → only then move on.
  4. Allow Bash for `node scripts/runner.mjs exec pnpm ...` in this repo; ensure server running (or let Playwright start its own on `PLAYWRIGHT_PORT=3101`); re-run `tests/e2e/audit-capture.spec.ts` plus the shell specs; produce 04/10–21 and eyeball dark + mobile.
- **Effort:** M–L (blocked on permission + operator seed + defect repairs, not new code volume)

### P1 — Important (schedule immediately after P0; P1-1/P1-2 gated on P0-2)

#### P1-1. Replace placeholder Overview stats with an operations workbench — reusing `reporting.ts`

- **Evidence:** source only (`10-overview.png` missing): `src/app/(app)/page.tsx` renders three equal `Card size=sm` blocks whose “stats” are “Foundation active”, branch count, “Stages 06–13” — no inventory value, pending approvals, low-stock or sales figures, no chart/sparkline anywhere; hierarchy is badges → heading → full-width emerald security banner → trivia cards → HealthCheckPanel → uniform 4-column module-link grid (`page.tsx:162-187`).
- **Sequencing:** highest user value (hit every session) but cannot be built before P0-2: real KPIs need applied migrations. Interim (with P0-1) only: delete stage copy, remove/move HealthCheckPanel, demote the banner to a one-line status strip.
- **Fix:** KPI tiles (low-stock count, pending approvals, today’s sales, transfers in flight) with `tabular-nums` + one trend delta each, sorted by urgency; drop the module-directory grid (sidebar already does this) or keep only modules with pending items. **Reuse `src/lib/services/reporting.ts`** — it already implements zoned sales aggregation (`Intl.DateTimeFormat` at :81) plus `lowStock`, `pendingOperations`, `branchComparison`, `dailyTrend` (:70-76); wire tiles to those services after migrations land rather than writing new aggregation queries. Re-shoot `10-overview.png` to verify.
- **Files:** `src/app/(app)/page.tsx`, `src/lib/services/reporting.ts` (reuse).
- **Effort:** L (M for interim strip/demote)

#### P1-2. Add shared Table/Select primitives; migrate workspaces off hand-rolled tables + raw palette colours

- **Evidence (corrected):** `src/components/ui/` contains only badge, button, card, input, label, separator, sheet — no `table.tsx`, `select.tsx`. Tables exist in inventory (`inventory-workspace.tsx:570,1058`), sales (`sales-workspace.tsx:1144,1294`), transfers (`transfers-workspace.tsx:1130`), procurement (`procurement-workspace.tsx:846,1282`) — **all already wrapped in `overflow-x-auto`**, so overflow is not the problem; consistency (`tabular-nums`, sticky header, hover) is. `approvals-workspace.tsx` has **no `<table>`** (only native `<select>`s) — the prior draft's migration list wrongly included it as a table. Native `<select>` count is **28 sites across 8 files** (settings, transfers, approvals, intelligence, app-shell, inventory, sales, procurement) — scope Select to all of them, not just the branch-scope control (`app-shell.tsx:119-136`, `h-8` = 32px). Workspaces hard-code raw palette classes (amber/emerald/sky/indigo); `globals.css` defines no `--success/--warning/--info` tokens. `src/app/loading.tsx` already provides an `animate-pulse` skeleton placeholder, which weakens the “no Skeleton” urgency — reuse that pattern instead of adding a primitive now.
- **Sequencing:** not a wholesale big-bang migration (largest/riskest refactor, unverifiable today). Primitives are created after P0-2 captures; migration is opportunistic per touched workspace, and must exist **before any new module** is built on hand-rolled tables.
- **Fix:** add `src/components/ui/table.tsx` (header row, `tabular-nums`, row hover, sticky header, `overflow-x-auto` wrapper) and `ui/select.tsx` once; migrate inventory/sales/transfers/procurement tables and all 28 native selects; replace raw amber/emerald/sky/indigo with `--warning/--success/--info` tokens in `globals.css`. Defer a Skeleton primitive — extend the `loading.tsx` pulse pattern if a second loading surface appears.
- **Files:** `src/components/ui/table.tsx`, `select.tsx`, `src/app/globals.css`, inventory/sales/transfers/procurement workspaces, `src/components/shell/app-shell.tsx`.
- **Effort:** L

#### P1-3. Fix touch targets and small-text legibility *(author-added — not judge-scored)*

- **Evidence:** `src/components/ui/input.tsx:10` `h-9` = 36px; branch `<select>` `h-8` = 32px (`app-shell.tsx:124`); **Button default size is also `h-8`** (`button.tsx` size variants: default `h-8`, `sm: h-7`, `lg: h-9`) — touch-target scope is wider than Input+select; visible in `02-login-mobile.png`. Login footer and sidebar metadata render at 11px (`text-[11px]`, `login-form.tsx:157`).
- **Contrast correction:** `--muted-foreground` #475569 on `--background` #f5f7f8 (`globals.css:58,47`) computes to roughly 7:1 — likely AA-passing. The legibility problem is the 11px **size**, not contrast. Do not darken tokens without a computed ratio.
- **Fix:** raise primary interactive targets (Input, Button default, branch select, login submit) to ≥44px on coarse pointers — e.g. `min-h-11` under `@media (pointer: coarse)` so dense desktop variants stay — rather than inflating every desktop control; bump sub-12px footer/badge text to 12px. Verify with the mobile shell spec + axe additions (§5).
- **Files:** `src/components/ui/input.tsx`, `button.tsx`, `src/components/shell/app-shell.tsx`, `src/components/auth/login-form.tsx`.
- **Effort:** S–M

#### P1-4. Resolve half-wired dark mode — first prove the mechanism from compiled CSS

- **Evidence (mechanism unverified — prior draft's claim withdrawn):** `src/app/globals.css:3` imports `shadcn/tailwind.css`; in shadcn v4 templates that file defines `@custom-variant dark (&:is(.dark *))` (class-based), and `node_modules/shadcn` is **absent in this checkout**, so compiled CSS was never checked. The prior draft grepped only `src/` and asserted Tailwind's OS-media default (“near-illegible amber-300 for OS-dark users”) — if the variant is class-based (likely), `dark:` classes are simply **dead code that never activates without a `.dark` ancestor**, since `globals.css` defines only light `:root` tokens and there is no ThemeProvider/next-themes in `src/`. `dark:` variants do appear in `button.tsx`, `badge.tsx`, and workspaces (e.g. `approvals-workspace.tsx` `dark:text-amber-300`).
- **Fix:** (1) Check build output first — grep the compiled CSS for `prefers-color-scheme` vs `.dark` selectors, or inspect the installed `shadcn/tailwind.css` once dependencies are installed; record the result. (2a) If class-based: delete the dead `dark:` classes (trivial, risk-free cleanup). (2b) Only if media-based was proven: delete them too, for the same reason. (3) Do **not** build a speculative `.dark` token block until authenticated captures exist and dark mode is a committed requirement; if later approved, that is a separate scoped task (`.dark` block mirroring every `:root` token + `@custom-variant dark` + `--success/--warning` tokens, then re-capture `20-overview-dark.png`).
- **Files:** `src/app/globals.css`, `src/components/ui/button.tsx`, `badge.tsx`, workspace components.
- **Effort:** S (verification + delete path) / M (full dark theme, deferred)

#### P1-5. Security headers and pilot threat model (previously unowned)

- **Evidence:** `next.config.ts` defines no `headers()` (no CSP/HSTS/X-Frame-Options/Referrer-Policy); `src/proxy.ts` only delegates to `handleProxySession`; no rate-limit/CORS/CSRF surface in `src/` (sign-in rate limiting is inherited from Supabase — `sign-in-error.ts` maps `over_request_rate_limit`/`too_many_requests`). Footer copy was the only security item in the prior draft.
- **Fix:** add a minimal header set via `next.config.ts` `headers()` (CSP, HSTS, X-Frame-Options or CSP `frame-ancestors`, Referrer-Policy, nosniff) and verify with `curl -I` against the running server. If EnterprisePilot stays on a trusted internal network for the pilot, record an explicit **“headers deferred, accepted risk”** decision instead — but make it a decision, not an omission. Rate-limiting beyond Supabase auth is deferred for a provisioned internal tool; revisit before any internet exposure.
- **Effort:** S

#### P1-6. Error visibility / observability (previously unowned)

- **Evidence:** `src/app/error.tsx` renders without logging the `error`/`digest` it receives; the codebase has exactly 3 `console.error` sites (`src/app/actions/intelligence.ts:160`, `src/app/actions/review.ts:133`, `src/lib/auth/sign-in-error.ts:38`); no Sentry/logger/analytics dependency in `package.json`. Once real users hit production, failures are invisible.
- **Fix (lazy version):** log `error.message` + `digest` from `error.tsx` (structured `console.error` is enough to start) so the digest in the UI correlates with a server log line; keep the existing three sites. Defer a Sentry-class dependency until there is an external deployment with volume to justify it — add when server logs prove insufficient.
- **Effort:** S

#### P1-7. Timezone-consistent date formatting now; full i18n explicitly deferred (previously unowned/inconsistent)

- **Evidence:** `reporting.ts:81` hard-codes `en-US` in `Intl.DateTimeFormat` (but correctly passes the org `timeZone`); `activity/page.tsx:142` and `approvals-workspace.tsx:240` call `toLocaleString()` with no locale/timezone — browser-local, contradicting the org-timezone claims in `page.tsx:73` and `review/page.tsx:30`. `components.json` sets `rtl:false`; no i18n library exists.
- **Fix:** change the two `toLocaleString()` sites to `Intl.DateTimeFormat` with the organization timezone from context (mirroring `reporting.ts`'s zoned pattern) — a two-site fix, do it now. Defer full i18n/RTL explicitly: no i18n library, no locale switching, until a second locale is a stated requirement.
- **Files:** `src/app/(app)/activity/page.tsx`, `src/components/approvals/approvals-workspace.tsx`.
- **Effort:** S

#### P1-8. Deployment/rollout path to a pilot (previously unowned)

- **Evidence:** ledger Stage 16 deployment = 0/5, Stage 17 release notes half credit; the headline verdict (“do not expose to a pilot until…”) named no target environment, no production env-var provisioning (the very `setupRequired` path P0-1 hardens), and no reconciliation of `curl :3100/login → 000` vs the ledger's “live `/login` 200” claim.
- **Fix:** name the pilot target (host, domain/TLS, who provisions `NEXT_PUBLIC_SUPABASE_URL`/anon keys in that environment, migration runbook = the P0-2 per-stage sequence), reconcile the server-reachability discrepancy, and finish Stage 17 release notes against the deployed build. Conscious skip, stated: **product analytics/telemetry** — no analytics dependency or event instrumentation; acceptable for a provisioned internal tool, revisit only if adoption questions arise that logs can't answer.
- **Effort:** M (sequence + provisioning + runbook; hosting itself operator-owned)

### P2 — Polish (after P0/P1; none of these block a provisioned pilot)

#### P2-1. Login presence and shell polish

- **Evidence:** `01`/`02` — lone centred `max-w-md` Card in a ~70%-empty viewport, dead-centre with large voids on mobile, no shadow; generic shadcn card presentation. Real, but provisioned users land here once per session.
- **Fix:** add restrained presence (subtle shadow/border definition, background treatment, consistent vertical rhythm) without marketing-page chrome — this is an internal ops tool. Re-shoot `01`/`02` to verify. Mobile shell claims remain source-derived until `21-overview-mobile.png` is captured under P0-2.
- **Effort:** S–M

#### P2-2. Webfont (Inter) — optional polish, weighed against cost

- **Evidence:** no `next/font`, `@font-face`, or font loading anywhere; `--font-ep-sans` (`globals.css:42-44`) names Inter/IBM Plex Sans first but nothing loads them, so `01`/`02` render in the system-sans fallback — which renders **fine** in both screenshots. The prior draft truncated here without weighing cost.
- **Verdict:** optional. If pursued, load Inter via `next/font` (self-hosted, `display: swap`, subset) and re-shoot `01`/`02` to confirm a visible improvement; weigh the webfont payload/CLS cost against a fallback that already looks clean. Do not block any pilot on this.
- **Effort:** S

#### P2-3. Explicit deferrals (decisions, not gaps)

- Full i18n/RTL (P1-7 covers the timezone fix now); product analytics (P1-8); full `.dark` theme (P1-4, only on committed requirement); Sentry-class monitoring (P1-6, only on external volume). Each gets revisited when its trigger condition is met, not before.

## 4. Sequencing

1. **P0-1** (copy strip + grep-zero audit) and the P1-4 compiled-CSS check can run immediately — neither needs a database.
2. **P0-2** in its stated order: fresh `check` → operator `db:bootstrap`/`db:seed` → per-stage repair → apply → verify (06 → 07 → 08 → 09 → 10 → 12) → audit-capture re-run.
3. **P1-5, P1-6, P1-7** (headers, error logging, timezone fix) — small, independent of migrations; land alongside P0-2.
4. **P1-1, P1-2** after captures exist (Overview KPIs on `reporting.ts`; Table/Select primitives before any new module).
5. **P1-3** with the mobile capture evidence; **P1-8** gates pilot exposure alongside P0-1/P0-2. **P2** last.

## 5. Verification / definition of done

- [ ] Grep-zero: `grep -rn "PostgreSQL RLS\|Stages 0\|service_role\|plannedStage\|/api/health" src/app src/components` returns no user-facing hits (P0-1 acceptance test).
- [ ] `pnpm run check` exit 0 on a fresh run (error-fix row → full credit); operator `db:bootstrap`/`db:seed` + fresh `check` + live sign-in proven (sign-in-fix row → full credit). Ledger updated first, then the % reported.
- [ ] Per-stage: repairs applied → migration applied → stage verification green, for 06/07/08/09/10/12 — recorded per stage, not bulk.
- [ ] Full e2e inventory run, not just audit-capture: `shell-desktop`, `shell-mobile`, `shell-shared`, `stage06-inventory`, `stage07-sales`, `stage08-transfers`, `stage09-procurement`, `stage12-approvals` — the stage specs will fail until their migrations are repaired/applied, which is expected signal, not a reason to skip them. Note CI (`.github/workflows/ci.yml`) gates the integration job off unless `EP_INTEGRATION_ENABLED=true` (:50) — run integration locally or enable deliberately; do not claim CI coverage that is switched off.
- [ ] Captures 04/10–21 produced and **viewed**: invalid-login state matches `sign-in-error.ts` generic mapping; dark capture interpreted against the P1-4 compiled-CSS finding.
- [ ] Compiled-CSS dark-variant result recorded (class-based vs media) before any `dark:` deletion.
- [ ] `curl -I` shows the P1-5 header set (or the accepted-risk decision is written down); `error.tsx` digest correlates with a logged line (P1-6 smoke check).
- [ ] Accessibility: add an axe check to the shell/mobile specs before making further a11y claims from P1-3/P2-1 — no axe run exists today.
- [ ] Server-reachability discrepancy reconciled (`curl 000` vs ledger “live 200”) and recorded in the ledger.

Project: enterprisepilot — 57% complete (60/105 per `PROJECT_STATUS.md`; unchanged by this plan — the percentage moves only when P0-2's exit criteria land and the ledger is updated)


---
Critic corrections applied: P0-2 mechanism is unverified and probably wrong: /storage/Projects/Antigravity projects/EnterprisePilot/src/app/globals.css:3 imports shadcn/tailwind.css, which in shadcn v4 templates defines `@custom-variant dark (&:is(.dark *))`. The draft only grepped src/ and asserted Tailwind's OS-media default. node_modules/shadcn was absent in this checkout, so compiled CSS was never checked. If class-based (likely), dark: classes are dead code that never activates without a .dark ancestor — not 'near-illegible amber-300 for OS-dark users'. Downgrade P0-2 to P1 cleanup pending a compiled-CSS check, or prove the media-variant claim from build output.; P0-3 sequencing conflicts with the ledger: PROJECT_STATUS.md says Stages 06-10 migrations are 'prepared, unapplied; audit repairs pending BEFORE each stage' with defects cataloged. Draft says simply 'apply Stages 06-10/12 migrations' (S-M). Correct sequence is per-stage repair -> apply -> verify, plus the missing prerequisites the ledger names: fresh `pnpm run check` exit 0 (error-fix row suspended at half credit) and operator-run db:bootstrap/db:seed (sign-in-fix row) before any authenticated capture can succeed. Bulk-applying unrepaired migrations is not an S-M permission task.; P0-1 misses a rendered dev surface on Overview: src/app/(app)/page.tsx:147 renders HealthCheckPanel (src/components/shell/health-check-panel.tsx), a user-facing 'Check /api/health' liveness tool sitting between the readiness cards and the module grid. The draft's Overview hierarchy (badges -> banner -> cards -> grid) omits it entirely, and the P1-1 fix never says to remove/move it. Add it to P0-1's strip list (or move to an admin/status route).; P0-1 overstates one disclosure and understates the remediation: login-form.tsx:79-83 prints missingKeys, but src/lib/supabase/config.ts:27,65 types them as only NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY — public-by-design names, low sensitivity. The real leak is the :76 'service_role key rejected... Configure the public anon or sb_publishable_ key' guidance. Fix should be a production-generic message (not <details> around key names), gated on NODE_ENV, plus a grep-zero audit for 'PostgreSQL RLS|Stages 0|service_role|plannedStage' in rendered copy. Draft also misses other plannedStage renders found by grep: page.tsx:169 badge and navigation.ts:31 disabledActionLabel ('Operational modules activate in Stages 06-13') rendered through module-empty-state.tsx.; P1-2 evidence is partly wrong: approvals-workspace.tsx has no <table> (only native <select>s at :525-628) — tables exist in inventory (:570,:1058), sales (:1144,:1294), transfers (:1130), procurement (:846,:1282), all already wrapped in overflow-x-auto. And src/app/loading.tsx already provides an animate-pulse skeleton placeholder, weakening the 'no Skeleton' urgency. Correct the migration list (drop approvals-as-table, credit existing overflow wrappers) and scope Select to the ~20 native <select> sites grep actually finds, not just app-shell.; P1-3 was never judge-scored ('Not scored separately') yet the draft presents judge-informed priorities throughout; either score it or label it author-added. Its contrast claim is also unmeasured: --muted-foreground #475569 on #f5f7f8 (globals.css:58,47) computes to roughly 7:1, likely AA-passing — the legibility problem is the 11px size, not contrast. Do not darken tokens without a computed ratio. Note Button default size is also h-9/h-8 (button.tsx:23-26), so touch-target scope is wider than Input+branch-select.; Judge scores (9/9/10, 5/10/gated, etc.) are unverifiable from any artifact in the repo and P0-3/P1-3 carry no scores at all; cite the judge outputs or drop the numeric authority. P1-1 also ignores that src/lib/services/reporting.ts already implements zoned sales aggregation (Intl.DateTimeFormat at :81) — Overview KPIs should reuse it after migrations land, not 'new aggregation queries'.; Draft as presented is truncated mid-sentence in P2-2 ('no next/font, @font-face, or font style...') with no closing sequencing, definition-of-done, or verification section. A plan cannot ship truncated; supply the remainder (fonts verdict: loading Inter via next/font is optional polish — the fallback stack renders fine in 01/02 — and should be weighed against webfont cost, which the draft never does).