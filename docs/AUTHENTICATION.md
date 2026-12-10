# Authentication, Session Lifecycle & Access Control — EnterprisePilot

**Related:** [README](../README.md) | [DATABASE_SETUP](DATABASE_SETUP.md) | [SECURITY_DESIGN](SECURITY_DESIGN.md) | [PERMISSIONS](PERMISSIONS.md) | [STAGE_05_VALIDATION](STAGE_05_VALIDATION.md)

---

## 1. Overview & Security Guarantees

Stage 05 integrates **Supabase Auth (`@supabase/ssr` `0.12.7` + `@supabase/supabase-js` `2.120.0`)** with Next.js 16 (`src/proxy.ts`), server-side authorization guards, and PostgreSQL Row-Level Security (RLS).

Key invariants enforced in Stage 05:

- **No public registration (`AUTH-001`):** Only provisioned organization accounts may sign in; there is no self-service signup or solo-admin bypass.
- **No client-claim trust (`BR-SEC-03`):** Every Server Component, Server Action, Route Handler, and PostgreSQL RPC verifies the session via `supabase.auth.getUser()` / `auth.uid()`—never trusting `getSession()`, cookies alone, or client-supplied `user_id`/`organization_id`/`role` inputs.
- **Fail-closed setup-required state & key-type safety:** `src/lib/supabase/config.ts` supports both `sb_publishable_...` and legacy `anon` JWT public keys (`NEXT_PUBLIC_SUPABASE_ANON_KEY` or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`), and explicitly rejects privileged `sb_secret_...` or `service_role` JWT keys if mistakenly placed in a public variable. When public configuration is absent or rejected, all protected routes redirect to `/login?reason=setup_required`, `/api/*` (except `/api/health`) returns `503`, and `/login` disables sign-in without granting demo access or leaking configuration values.
- **Minimal liveness probe:** `GET /api/health` returns `{ status: "ok", service: "enterprisepilot", mode: "liveness" }` (`200`, `Cache-Control: no-store`) without claiming database readiness or exposing environment state.

---

## 2. Session Lifecycle

1. **Request Proxy (`src/proxy.ts` → `src/lib/supabase/proxy.ts`):**
   - Runs on all non-static Next.js requests before page rendering.
   - Bypasses `/api/health` and `/api/cron/*`.
   - When Supabase public configuration is present, creates a per-request `@supabase/ssr` server client and calls `supabase.auth.getClaims()` to verify JWT signature/expiry and refresh expiring cookies, applying `@supabase/ssr` anti-caching headers (`Cache-Control: private, no-cache, no-store, must-revalidate, max-age=0`, `Expires: 0`, `Pragma: no-cache`).
   - Redirects unauthenticated page requests to `/login` (attaching `?reason=session_expired` when stale `sb-*` auth cookies were present, and sanitized `?next=<path>` when applicable).
   - Rejects unauthenticated `/api/*` requests with HTTP `401` JSON (`no-store`).
   - Allows `next-action` POST requests to pass through to their Server Action so `requireAuthorizedContext()` returns structured `UNAUTHENTICATED` envelopes.

2. **Server Verification & Membership Resolution (`src/lib/auth/context.ts`):**
   - `resolveWorkspaceAuthState()` calls `supabase.auth.getUser()` (live Auth server validation, catching revoked sessions/deleted users immediately).
   - Queries `public.organization_memberships`, `public.organizations`, `public.user_profiles`, `public.branches`, and `public.member_branch_assignments` live on each request using the caller's JWT.
   - Because membership and branch scope are re-read from PostgreSQL on every request, deactivating a membership or changing role/branch scope takes immediate effect without waiting for JWT expiration.
   - `getCachedWorkspaceAuthState` uses React `cache()` strictly to deduplicate within a single SSR render pass; Server Actions and Route Handlers call `requireAuthorizedContext()` directly (uncached).

3. **Login, Logout & Safe Redirects (`src/app/actions/auth.ts`, `src/lib/validation/redirect.ts`):**
   - `signInAction`: validates credentials with Zod, calls `supabase.auth.signInWithPassword`, clears any prior `ep_active_branch` cookie, revalidates `"/"`, and redirects only to paths validated by `sanitizeRedirectPath()`.
   - `sanitizeRedirectPath`: rejects empty strings, external URLs, protocol-relative `//` targets, backslash/encoded-slash tricks (`/\`, `/%2f%2f`, `/%5c`), control characters, and `/login` / `/auth/` loops, coercing any unsafe target to `"/"`.
   - `signOutAction`: calls `supabase.auth.signOut({ scope: "local" })`, deletes `ep_active_branch`, revalidates `"/"`, and redirects to `/login`.

---

## 3. Role & Branch Enforcement Across Three Layers

| Layer                                                                           | Enforcement Mechanism                                                                                                                                                                                                                                                                                                                                                                                   |
| :------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. UI / Shell (`src/components/shell/app-shell.tsx`)**                        | Filters navigation items with `canAccessRoute(role, href)`. Renders branch selector `<select>` **only** when `eligibleBranches.length > 1`. Keys main workspace content by `${organization.id}:${activeBranchId}` so switching context drops stale React state.                                                                                                                                         |
| **2. Server Guards (`src/lib/auth/permissions.ts`, `src/lib/auth/context.ts`)** | Every protected route calls `requireRouteAccess(routePath)` directly in its `page.tsx` (defending soft client navigations where layouts do not re-render). Actions call `requireAuthorizedContext({ capability, branchId, organizationId })`. `setActiveBranchAction` validates selections against live `eligibleBranches` and binds cookie `ep_active_branch` as `${organizationId}:${branchIdOrAll}`. |
| **3. PostgreSQL RLS & RPCs (`supabase/migrations/*`)**                          | `private.current_membership()` and `private.has_branch_access(org_id, branch_id)` (`SECURITY DEFINER`, `SET search_path = ''`) enforce identical tenant and branch isolation directly in PostgreSQL, blocking direct PostgREST reads and writes.                                                                                                                                                        |

### Route Access Summary (Stage 05)

- `org_admin`: Full access across all 9 routes, org-wide branch visibility, and `/settings` live branch/membership directory.
- `branch_manager`: Access to `/`, `/inventory`, `/transfers`, `/procurement`, `/sales`, `/intelligence`, `/approvals`, `/activity`, and read-only own scope on `/settings` (`Membership & Branch Administration Restricted`).
- `procurement_manager`: Org-wide access to `/`, `/inventory`, `/transfers`, `/procurement`, `/sales` (reporting read-only), `/intelligence`, `/approvals`, `/activity`, and read-only own scope on `/settings`.
- `sales_staff`: Allowed on `/`, `/inventory`, `/sales`, `/intelligence`, and read-only own scope on `/settings`; **denied** on `/transfers`, `/procurement`, `/approvals`, and `/activity` (server renders `RouteAccessDenied`).
- `read_only_analyst`: Read-only access across operational routes + `/activity` + `/approvals`; restricted from `/settings` administration.

---

## 4. Runtime Environment Variables (Names Only)

Configure real values **only** in `/home/irfan/.local/share/enterprisepilot-runner/.env.local` (never on the USB drive or in Git):

- Public client-safe:
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- Server-only privileged (setup/seed/integration tests only):
  - `SUPABASE_SERVICE_ROLE_KEY`
  - `SUPABASE_DB_URL`
  - `SUPABASE_TARGET_ENV` (`development`)
  - `EP_BOOTSTRAP_ADMIN_EMAIL`, `EP_BOOTSTRAP_ADMIN_PASSWORD`, `EP_BOOTSTRAP_ADMIN_NAME`
  - `EP_BOOTSTRAP_ORG_NAME`, `EP_BOOTSTRAP_ORG_SLUG`, `EP_BOOTSTRAP_ORG_TIMEZONE`, `EP_BOOTSTRAP_ORG_CURRENCY`
  - `EP_TEST_USER_PASSWORD`
