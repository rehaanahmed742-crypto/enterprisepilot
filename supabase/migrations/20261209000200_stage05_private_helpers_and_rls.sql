-- Stage 05: Private Authorization Helpers, Least-Privilege Table Grants, and RLS Policies
-- Enforces SECURITY_DESIGN.md §2, §3, §5 and PERMISSIONS.md across all Stage 05 tables.

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon;
GRANT USAGE ON SCHEMA private TO authenticated;
GRANT USAGE ON SCHEMA private TO service_role;

-- ---------------------------------------------------------------------------
-- 1. Non-Recursive Private Authorization Helpers (anchored on auth.uid())
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.current_membership()
RETURNS TABLE (
  organization_id uuid,
  membership_id uuid,
  role text
)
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
  SELECT CASE
    WHEN p_org_id IS NULL OR p_branch_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public.organization_memberships om
      JOIN public.branches b
        ON b.organization_id = om.organization_id
       AND b.id = p_branch_id
      LEFT JOIN public.member_branch_assignments mba
        ON mba.organization_id = om.organization_id
       AND mba.membership_id = om.id
       AND mba.branch_id = p_branch_id
      WHERE om.user_id = auth.uid()
        AND om.is_active = true
        AND om.organization_id = p_org_id
        AND (
          om.role IN ('org_admin', 'procurement_manager', 'read_only_analyst')
          OR (
            om.role IN ('branch_manager', 'sales_staff')
            AND mba.branch_id IS NOT NULL
          )
        )
    )
  END;
$$;

CREATE OR REPLACE FUNCTION private.shares_organization_with(p_target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_target_user_id IS NULL THEN false
    WHEN p_target_user_id = auth.uid() THEN true
    ELSE EXISTS (
      SELECT 1
      FROM public.organization_memberships caller_om
      JOIN public.organization_memberships target_om
        ON target_om.organization_id = caller_om.organization_id
      WHERE caller_om.user_id = auth.uid()
        AND caller_om.is_active = true
        AND target_om.user_id = p_target_user_id
    )
  END;
$$;

REVOKE ALL ON FUNCTION private.set_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.validate_iana_timezone() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.prevent_audit_log_mutation() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION private.current_membership() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.current_membership() TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.has_branch_access(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.has_branch_access(uuid, uuid) TO authenticated, service_role;

REVOKE ALL ON FUNCTION private.shares_organization_with(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.shares_organization_with(uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Strict Table-Level Privileges (Prevent Direct PostgREST Write Bypasses)
-- ---------------------------------------------------------------------------

REVOKE ALL ON TABLE public.organizations FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.branches FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.user_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.organization_memberships FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.member_branch_assignments FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.organizations TO authenticated;
GRANT SELECT ON TABLE public.branches TO authenticated;
GRANT SELECT ON TABLE public.user_profiles TO authenticated;
GRANT UPDATE (full_name) ON TABLE public.user_profiles TO authenticated;
GRANT SELECT ON TABLE public.organization_memberships TO authenticated;
GRANT SELECT ON TABLE public.member_branch_assignments TO authenticated;
GRANT SELECT ON TABLE public.audit_logs TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Enable & Force Row-Level Security on Every Table
-- ---------------------------------------------------------------------------

ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organizations FORCE ROW LEVEL SECURITY;

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches FORCE ROW LEVEL SECURITY;

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE public.organization_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.organization_memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE public.member_branch_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.member_branch_assignments FORCE ROW LEVEL SECURITY;

ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
-- 4. RLS Policies
-- ---------------------------------------------------------------------------

CREATE POLICY organizations_select_own
  ON public.organizations
  FOR SELECT
  TO authenticated
  USING (
    id = (SELECT cm.organization_id FROM private.current_membership() cm)
  );

CREATE POLICY branches_select_scoped
  ON public.branches
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM private.current_membership() cm
      WHERE cm.organization_id = branches.organization_id
        AND (
          cm.role IN ('org_admin', 'procurement_manager', 'read_only_analyst')
          OR (
            cm.role = 'branch_manager'
            AND (
              branches.is_active = true
              OR private.has_branch_access(branches.organization_id, branches.id)
            )
          )
          OR (
            cm.role = 'sales_staff'
            AND branches.is_active = true
            AND private.has_branch_access(branches.organization_id, branches.id)
          )
        )
    )
  );

CREATE POLICY user_profiles_select_org
  ON public.user_profiles
  FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    OR private.shares_organization_with(id)
  );

CREATE POLICY user_profiles_update_self_name
  ON public.user_profiles
  FOR UPDATE
  TO authenticated
  USING (
    id = auth.uid()
    AND EXISTS (SELECT 1 FROM private.current_membership())
  )
  WITH CHECK (
    id = auth.uid()
    AND EXISTS (SELECT 1 FROM private.current_membership())
  );

CREATE POLICY organization_memberships_select_scoped
  ON public.organization_memberships
  FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM private.current_membership() cm
      WHERE cm.organization_id = organization_memberships.organization_id
        AND cm.role = 'org_admin'
    )
  );

CREATE POLICY member_branch_assignments_select_scoped
  ON public.member_branch_assignments
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM private.current_membership() cm
      WHERE cm.organization_id = member_branch_assignments.organization_id
        AND (
          cm.membership_id = member_branch_assignments.membership_id
          OR cm.role = 'org_admin'
        )
    )
  );

CREATE POLICY audit_logs_select_scoped
  ON public.audit_logs
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM private.current_membership() cm
      WHERE cm.organization_id = audit_logs.organization_id
        AND (
          cm.role IN ('org_admin', 'read_only_analyst')
          OR (
            cm.role = 'procurement_manager'
            AND audit_logs.entity_type IN (
              'product',
              'branch_stock',
              'stock_ledger',
              'supplier',
              'supplier_product',
              'purchase_order',
              'goods_receipt',
              'transfer',
              'proposal',
              'agent_run'
            )
          )
          OR (
            cm.role = 'branch_manager'
            AND audit_logs.branch_id IS NOT NULL
            AND private.has_branch_access(audit_logs.organization_id, audit_logs.branch_id)
          )
        )
    )
  );
