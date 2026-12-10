# Security & Database Access Design — EnterprisePilot

**Related:** [PERMISSIONS](PERMISSIONS.md) | [ARCHITECTURE](ARCHITECTURE.md) | [DATABASE](DATABASE.md) | [BUSINESS_RULES](BUSINESS_RULES.md) | [ACCEPTANCE_CRITERIA](ACCEPTANCE_CRITERIA.md)

---

## 1. Identity & Membership Resolution Flow

1. **Token Refresh (`proxy.ts`):** `@supabase/ssr` refreshes expired JWT cookies across app routes.
2. **Server Verification (`supabase.auth.getUser()`):** Every Server Component, Server Action, and Route Handler verifies the JWT signature and revocation state directly against Supabase Auth—never trusting raw cookie payloads (`getSession()`) or client-supplied `user_id`/`organization_id`/`role` headers.
3. **Membership & Branch Lookup:** Server context queries `organization_memberships` and `member_branch_assignments` for `auth.uid()` (`is_active = true`).
4. **Role Removal / Deactivation Effect:**
   - When an `org_admin` updates or deactivates a membership (`is_active = false`, role changed, or branch assignment removed), every subsequent Server Component, Server Action, Route Handler, AI tool, and PostgreSQL RLS/RPC call re-reads `organization_memberships` and `member_branch_assignments` live on that request—taking **immediate effect** without waiting for JWT expiration!
   - Even if an attacker holds a still-unexpired access token for the next few minutes, both the server guard and PostgreSQL RLS/RPC immediately deny operations matching the removed role/branch (`AC-APR-02`, `AC-SEC-03`).

---

## 2. Database Privilege Model (Preventing Direct API Bypass)

Because Supabase exposes PostgREST (`supabase.from(...)`) directly to any client carrying the public anon key + user JWT, **RLS `INSERT`/`UPDATE`/`DELETE` policies alone are NOT sufficient** if clients could directly `UPDATE branch_stock` or insert fake `COMPLETED` sales without executing transactional invariants.

### Table-Level Grants (`anon` vs. `authenticated`)

| Table Group                        | `anon` Grants           | `authenticated` Grants                                                                                                 | Permitted Mutation Entry Point                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| :--------------------------------- | :---------------------- | :--------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **All Business & Identity Tables** | **NONE** (`REVOKE ALL`) | `SELECT` only (filtered strictly by RLS)                                                                               | **Transactional PostgreSQL RPCs (`fn_*`)** only — `INSERT`, `UPDATE`, `DELETE` are **REVOKED** from `authenticated` on all core tables (`branch_stock`, `stock_ledger`, `sales`, `sale_items`, `returns`, `return_items`, `transfers`, `transfer_items`, `purchase_orders`, `purchase_order_items`, `goods_receipts`, `goods_receipt_items`, `proposals`, `proposal_versions`, `proposal_approvals`, `proposal_executions`, `agent_runs`, `agent_steps`, `idempotency_keys`, `audit_logs`, `organization_memberships`, `member_branch_assignments`, `products`, `suppliers`, `supplier_products`, `branches`, `organizations`). |
| **Exceptions**                     | NONE                    | `SELECT` on `user_profiles` (own org users); optional `UPDATE` only on `user_profiles.full_name` for `id = auth.uid()` | `fn_manage_membership` for memberships; `auth` trigger for initial profile creation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

**Result:** Direct `supabase.from('branch_stock').update(...)` or `supabase.from('proposals').update({ status: 'APPROVED' })` fails immediately at PostgreSQL privilege check (`42501 permission denied`), even for a valid `org_admin` JWT! Every business mutation must pass through its exact validated RPC (`fn_*`).

---

## 3. Non-Recursive RLS Helper Functions

To avoid PostgreSQL `infinite recursion detected in policy` when policies on `organization_memberships` or business tables check the caller's membership/branch assignments, helper functions live in a dedicated **`private` schema** (excluded from PostgREST API schema exposure!) as `SECURITY DEFINER`, `STABLE`, with `SET search_path = ''`:

```sql
-- Example documentation blueprint (not a migration file)
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION private.current_membership()
RETURNS TABLE (organization_id uuid, membership_id uuid, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT om.organization_id, om.id, om.role
  FROM public.organization_memberships om
  WHERE om.user_id = auth.uid()
    AND om.is_active = true
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION private.has_branch_access(p_org_id uuid, p_branch_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.organization_memberships om
    LEFT JOIN public.member_branch_assignments mba
      ON mba.organization_id = om.organization_id
     AND mba.membership_id = om.id
     AND mba.branch_id = p_branch_id
    WHERE om.user_id = auth.uid()
      AND om.is_active = true
      AND om.organization_id = p_org_id
      AND (
        om.role IN ('org_admin', 'procurement_manager', 'read_only_analyst')
        OR (om.role IN ('branch_manager', 'sales_staff') AND mba.branch_id IS NOT NULL)
      )
  );
$$;
```

**Helper Function Security Checklist:**

- **Invoker vs. Definer:** Helper lookup functions in `private.*` use `SECURITY DEFINER` strictly for read-only membership/branch resolution (eliminating RLS recursion on `organization_memberships`); `SET search_path = ''` + full `public.*` schema qualification blocks search-path hijacking.
- **Execute Grants:** `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION ... TO authenticated;`
- **Identity & Tenant Checks:** Every `private.*` helper anchors unconditionally on `auth.uid()` (never accepting a caller-supplied `user_id` argument).

---

## 4. Transactional Mutation RPC Security (`public.fn_*`)

- **Invoker vs. Definer:** Transactional RPCs (`fn_record_sale`, `fn_record_return`, `fn_record_stock_adjustment`, `fn_create_transfer`, `fn_review_transfer`, `fn_dispatch_transfer`, `fn_receive_transfer`, `fn_cancel_transfer`, `fn_create_po`, `fn_review_po`, `fn_cancel_po`, `fn_record_goods_receipt`, `fn_create_proposal`, `fn_edit_proposal`, `fn_review_proposal`, `fn_execute_proposal`, `fn_upsert_product`, `fn_upsert_supplier`, `fn_manage_membership`, `fn_log_agent_run`) are defined with `SECURITY DEFINER` + `SET search_path = ''` so they can mutate privilege-revoked tables (`branch_stock`, `stock_ledger`, `audit_logs`, etc.) atomically.
- **Mandatory First Lines of Every User-Facing `fn_*`:**
  1. Resolve `v_uid := auth.uid()`. If `NULL`, raise `401 UNAUTHENTICATED`.
  2. Query `public.organization_memberships` for `user_id = v_uid AND is_active = true`. If missing, raise `403 FORBIDDEN`.
  3. Assert caller `role` and (where branch-scoped) `public.member_branch_assignments` matches the exact permission rule in [PERMISSIONS.md](PERMISSIONS.md).
  4. Verify target entities (`branch_id`, `product_id`, `supplier_id`, `sale_id`, `transfer_id`, `po_id`, `proposal_id`) belong to `v_membership.organization_id`. (Never reveal whether an ID exists in another organization—always return generic not-found/denied.)
- **Execute Grants:** `REVOKE ALL FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION public.fn_* TO authenticated;`.
- **Service-Role Constraint:**
  - `SUPABASE_SERVICE_ROLE_KEY` is **forbidden** in user-facing Server Components, Server Actions, AI tools, and `/api/ai/*` or `/api/reports/*` routes.
  - Permitted **exclusively** in:
    1. Optional cron route `/api/cron/expire-proposals` (gated by constant-time `CRON_SECRET` header check, calling only `private.fn_expire_stale_proposals()`).
    2. Stage 05/14 synthetic seed & automated integration test fixtures (never deployed as an app route).

---

## 5. Parent & Child Table RLS `SELECT` Policies

Every table has `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` AND `FORCE ROW LEVEL SECURITY` (so even table owners/views behave predictably under RLS unless explicitly `SECURITY DEFINER`).

| Table(s)                                                                           | `SELECT` RLS Policy Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| :--------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organizations`                                                                    | `id = (SELECT organization_id FROM private.current_membership())`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `branches`                                                                         | `organization_id = (SELECT organization_id FROM private.current_membership())` _(Note: `sales_staff` UI/service limits operational selectors to assigned branches; peer branch metadata for transfer counterparty selection is allowed for `branch_manager` per [PERMISSIONS.md](PERMISSIONS.md) §2)_                                                                                                                                                                                                                                                                                      |
| `organization_memberships`, `member_branch_assignments`                            | Own org `org_admin` sees all org memberships; other active members see `user_id = auth.uid()` (own membership & branch assignments only).                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `products`, `suppliers`, `supplier_products`                                       | `organization_id = (SELECT organization_id FROM private.current_membership())`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `branch_stock`, `stock_ledger`                                                     | `private.has_branch_access(organization_id, branch_id)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `sales`, `sale_items`                                                              | `sales`: `private.has_branch_access(organization_id, branch_id)`. `sale_items`: `private.has_branch_access(organization_id, branch_id)` (and composite FK `(organization_id, branch_id, sale_id)` locks it to its parent `sales` row).                                                                                                                                                                                                                                                                                                                                                     |
| `returns`, `return_items`                                                          | `returns`: `private.has_branch_access(organization_id, branch_id)`. `return_items` (no `branch_id` column): joins parent `returns r` on `(r.organization_id, r.id) = (return_items.organization_id, return_items.return_id)` enforcing `private.has_branch_access(r.organization_id, r.branch_id)`.                                                                                                                                                                                                                                                                                        |
| `transfers`, `transfer_items`                                                      | `transfers`: `organization_id = (SELECT organization_id FROM private.current_membership())` AND (`role IN ('org_admin','procurement_manager','read_only_analyst')` OR (`role = 'branch_manager'` AND (`private.has_branch_access(organization_id, source_branch_id)` OR `private.has_branch_access(organization_id, destination_branch_id)`))). `transfer_items` (no branch columns): joins parent `transfers t` on `(t.organization_id, t.id) = (transfer_items.organization_id, transfer_items.transfer_id)` applying the exact parent predicate (`sales_staff` denied).                 |
| `purchase_orders`, `purchase_order_items`, `goods_receipts`, `goods_receipt_items` | Parent tables (`purchase_orders`, `goods_receipts`): `role IN ('org_admin','procurement_manager','read_only_analyst')` in same org, OR (`role = 'branch_manager'` AND `private.has_branch_access(organization_id, destination_branch_id)`). Child tables (`purchase_order_items`, `goods_receipt_items`, which lack `destination_branch_id`): join their respective parent `purchase_orders` / `goods_receipts` row on `(organization_id, parent_id)` enforcing the identical parent predicate (`sales_staff` denied).                                                                     |
| `proposals`, `proposal_versions`, `proposal_approvals`, `proposal_executions`      | `proposals`: `role IN ('org_admin','procurement_manager','read_only_analyst')` in same org, OR (`role = 'branch_manager'` AND (`private.has_branch_access(organization_id, target_branch_id)` OR (`source_branch_id IS NOT NULL` AND `private.has_branch_access(organization_id, source_branch_id)`))). Child tables (`proposal_versions`, `proposal_approvals`, `proposal_executions`, which lack branch columns): join parent `proposals p` on `(p.organization_id, p.id) = (child.organization_id, child.proposal_id)` enforcing the identical parent predicate (`sales_staff` denied). |
| `agent_runs`, `agent_steps`                                                        | `agent_runs`: same org; `org_admin`, `procurement_manager`, `read_only_analyst` see org runs; `branch_manager` and `sales_staff` see only `initiated_by = auth.uid()`. `agent_steps` (no `initiated_by` column): joins parent `agent_runs ar` on `(ar.organization_id, ar.id) = (agent_steps.organization_id, agent_steps.agent_run_id)` enforcing the identical parent predicate.                                                                                                                                                                                                         |
| `audit_logs`                                                                       | Same org; `org_admin`, `read_only_analyst` see all org audit rows; `procurement_manager` sees procurement/inventory/AI/proposal entity types; `branch_manager` sees rows where `private.has_branch_access(organization_id, branch_id)` (excluding unrelated branches); `sales_staff` **denied (`false`)**!                                                                                                                                                                                                                                                                                 |
| `idempotency_keys`                                                                 | `false` for `authenticated` direct `SELECT` (read/managed strictly inside RPCs; avoids leaking internal payload hashes across users).                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

---

## 6. Operation-to-Permission Mapping & Inherited Scope for Reports & AI Tools

- **Reports (`RPT-001`):** Run inside Next.js server using the caller's `@supabase/ssr` client (user JWT). Server guard rejects `sales_staff` (`403`) and restricts `branch_manager` to assigned `branch_ids`; underlying PostgreSQL RLS on `sales` and `returns` independently enforces identical tenant + branch isolation (`private.has_branch_access`).
- **AI Tools (`AI-001`, `AI-002`):** Every AI SDK tool executes inside the request context using the caller's `AuthorizedContext` (`supabase` user-JWT client). Tools **never** use `service_role` and **never** accept `organization_id` from LLM output; `branch_id` tool arguments are validated against `caller.branch_ids` and simultaneously bounded by RLS.

---

## 7. Negative-Test Design (For Stage 14 Implementation)

| Negative Test Case                                                                                               | Target Layer(s)                                | Expected Outcome                                                               |
| :--------------------------------------------------------------------------------------------------------------- | :--------------------------------------------- | :----------------------------------------------------------------------------- |
| Org A user reads/queries Org B `products`, `sales`, `transfers`, `purchase_orders`, `proposals`, `audit_logs`    | Server Route + Direct PostgREST `SELECT` (RLS) | `403`/`404` from server; `0` rows from direct PostgREST (`AC-SEC-01`)          |
| `sales_staff` (Branch A) attempts sale/return/stock view on Branch B, or report/audit view on Branch A           | Server Action + RLS + RPC                      | `403 Forbidden`; `0` mutations (`AC-SEC-02`)                                   |
| `branch_manager` (Branch A) calls `AI-002` proposal generation or reads Branch B stock                           | Route Handler + RLS                            | `403 Forbidden` on `AI-002`; `0` Branch B stock rows (`AC-SEC-02`, `AC-AI-03`) |
| Any user attempts direct PostgREST `UPDATE branch_stock` or `INSERT stock_ledger` or `DELETE audit_logs`         | PostgreSQL Table Grants + Trigger              | `42501 permission denied` (`BR-SEC-04`, `BR-INV-02`)                           |
| `branch_manager` calls `fn_manage_membership` to promote self to `org_admin` or add Branch B                     | `fn_manage_membership` RPC                     | `403 Forbidden`; membership unchanged (`AC-SEC-04`)                            |
| Creator/last editor calls `fn_review_transfer`, `fn_review_po`, or `fn_review_proposal` (`APPROVED`) on own item | RPC + DB `CHECK` constraint                    | `403`/`422 SELF_APPROVAL_FORBIDDEN` (`DEC-006`)                                |
| Expired/revoked JWT calls `fn_record_sale` or `fn_execute_proposal`                                              | Server Guard + RPC `auth.uid()`                | `401 Unauthorized`; zero writes (`AC-SEC-03`)                                  |
| Membership deactivated mid-session, then old JWT calls `fn_record_sale`                                          | RPC live `organization_memberships` lookup     | `403 Forbidden`; immediate revocation (`AC-APR-02`)                            |
