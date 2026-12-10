-- Stage 05: Hardened Transactional RPC Functions (SECURITY DEFINER, SET search_path = '')
-- Caller identity is ALWAYS derived from auth.uid(); client-supplied org/role/actor IDs are never trusted.

-- ---------------------------------------------------------------------------
-- 1. fn_manage_membership: Org Admin updates member role, branch scope, and active status
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_manage_membership(
  p_target_user_id uuid,
  p_role text,
  p_branch_ids uuid[],
  p_is_active boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_uid uuid;
  v_caller_org_id uuid;
  v_caller_membership_id uuid;
  v_caller_role text;
  v_caller_is_active boolean;
  v_target public.organization_memberships%ROWTYPE;
  v_dedup_branch_ids uuid[];
  v_existing_branch_count integer;
  v_active_branch_count integer;
  v_remaining_admin_count integer;
  v_before_branches uuid[];
  v_after_branches uuid[];
  v_requires_branches boolean;
BEGIN
  -- 1. Authenticate caller from verified JWT session
  v_caller_uid := auth.uid();
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.'
      USING ERRCODE = '28000';
  END IF;

  -- 2. Initial caller active membership & org_admin check (re-verified post-lock below)
  SELECT om.organization_id, om.id, om.role
    INTO v_caller_org_id, v_caller_membership_id, v_caller_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_caller_uid
    AND om.is_active = true
  LIMIT 1;

  IF v_caller_org_id IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Active organization membership required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_caller_role <> 'org_admin' THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an active organization administrator can manage memberships.'
      USING ERRCODE = '42501';
  END IF;

  -- 3. Validate input parameters (guard NULL explicitly against SQL 3-valued logic)
  IF p_target_user_id IS NULL OR p_role IS NULL OR p_is_active IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: target user, role, and active flag are required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_role IS NULL OR p_role NOT IN (
    'org_admin',
    'branch_manager',
    'procurement_manager',
    'sales_staff',
    'read_only_analyst'
  ) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Unsupported role "%".', COALESCE(p_role, '<null>')
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(
    ARRAY(
      SELECT DISTINCT b_id
      FROM pg_catalog.unnest(COALESCE(p_branch_ids, ARRAY[]::uuid[])) AS b_id
      WHERE b_id IS NOT NULL
      ORDER BY b_id ASC
    ),
    ARRAY[]::uuid[]
  ) INTO v_dedup_branch_ids;

  v_requires_branches := p_role IN ('branch_manager', 'sales_staff');

  IF p_is_active = true AND v_requires_branches AND pg_catalog.cardinality(v_dedup_branch_ids) = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Active branch-scoped roles require at least one assigned branch.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT v_requires_branches AND pg_catalog.cardinality(v_dedup_branch_ids) > 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Organization-wide roles must not specify branch assignments.'
      USING ERRCODE = '22023';
  END IF;

  -- 4. Acquire deterministic locks: branches FOR SHARE first, then all org memberships FOR UPDATE
  IF pg_catalog.cardinality(v_dedup_branch_ids) > 0 THEN
    PERFORM b.id
    FROM public.branches b
    WHERE b.organization_id = v_caller_org_id
      AND b.id = ANY(v_dedup_branch_ids)
    ORDER BY b.id ASC
    FOR SHARE;
  END IF;

  PERFORM om.id
  FROM public.organization_memberships om
  WHERE om.organization_id = v_caller_org_id
  ORDER BY om.id ASC
  FOR UPDATE;

  -- 5. Re-verify caller post-lock to prevent concurrent dual-admin self/peer demotion races
  SELECT om.role, om.is_active
    INTO v_caller_role, v_caller_is_active
  FROM public.organization_memberships om
  WHERE om.organization_id = v_caller_org_id
    AND om.id = v_caller_membership_id;

  IF NOT FOUND OR v_caller_is_active IS NOT TRUE OR v_caller_role <> 'org_admin' THEN
    RAISE EXCEPTION 'FORBIDDEN: Caller administrator privileges are no longer active.'
      USING ERRCODE = '42501';
  END IF;

  -- 6. Lookup target membership in caller's org ONLY (masks cross-org user existence identically to not-found)
  SELECT om.*
    INTO v_target
  FROM public.organization_memberships om
  WHERE om.organization_id = v_caller_org_id
    AND om.user_id = p_target_user_id;

  IF v_target.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Membership not found in this organization.'
      USING ERRCODE = 'P0002';
  END IF;

  -- 7. Enforce last active org_admin invariant (BR-SEC-02 / AC-SEC-04)
  IF v_target.role = 'org_admin'
     AND v_target.is_active = true
     AND (p_role <> 'org_admin' OR p_is_active = false) THEN
    SELECT pg_catalog.count(*)::integer
      INTO v_remaining_admin_count
    FROM public.organization_memberships om
    WHERE om.organization_id = v_caller_org_id
      AND om.role = 'org_admin'
      AND om.is_active = true
      AND om.id <> v_target.id;

    IF v_remaining_admin_count < 1 THEN
      RAISE EXCEPTION 'INVALID_STATE: Organization must retain at least one active organization administrator.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  -- 8. Verify all requested branches belong to caller's org and are active
  IF pg_catalog.cardinality(v_dedup_branch_ids) > 0 THEN
    SELECT
      pg_catalog.count(*)::integer,
      pg_catalog.count(*) FILTER (WHERE b.is_active = true)::integer
      INTO v_existing_branch_count, v_active_branch_count
    FROM public.branches b
    WHERE b.organization_id = v_caller_org_id
      AND b.id = ANY(v_dedup_branch_ids);

    IF v_existing_branch_count <> pg_catalog.cardinality(v_dedup_branch_ids) THEN
      RAISE EXCEPTION 'NOT_FOUND: One or more branches were not found in this organization.'
        USING ERRCODE = 'P0002';
    END IF;

    IF v_active_branch_count <> pg_catalog.cardinality(v_dedup_branch_ids) THEN
      RAISE EXCEPTION 'INVALID_STATE: Inactive branches cannot be assigned to active memberships.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT COALESCE(ARRAY(
    SELECT mba.branch_id
    FROM public.member_branch_assignments mba
    WHERE mba.organization_id = v_caller_org_id
      AND mba.membership_id = v_target.id
    ORDER BY mba.branch_id ASC
  ), ARRAY[]::uuid[]) INTO v_before_branches;

  -- 9. Apply membership & branch assignment updates transactionally
  UPDATE public.organization_memberships
  SET role = p_role,
      is_active = p_is_active,
      updated_at = pg_catalog.now()
  WHERE organization_id = v_caller_org_id
    AND id = v_target.id;

  DELETE FROM public.member_branch_assignments mba
  WHERE mba.organization_id = v_caller_org_id
    AND mba.membership_id = v_target.id;

  IF p_is_active = true AND v_requires_branches AND pg_catalog.cardinality(v_dedup_branch_ids) > 0 THEN
    INSERT INTO public.member_branch_assignments (organization_id, membership_id, branch_id)
    SELECT v_caller_org_id, v_target.id, b_id
    FROM pg_catalog.unnest(v_dedup_branch_ids) AS b_id;
  END IF;

  SELECT COALESCE(ARRAY(
    SELECT mba.branch_id
    FROM public.member_branch_assignments mba
    WHERE mba.organization_id = v_caller_org_id
      AND mba.membership_id = v_target.id
    ORDER BY mba.branch_id ASC
  ), ARRAY[]::uuid[]) INTO v_after_branches;

  -- 10. Append immutable audit log record
  INSERT INTO public.audit_logs (
    organization_id,
    branch_id,
    actor_id,
    actor_role,
    entity_type,
    entity_id,
    action,
    before_state,
    after_state,
    metadata
  )
  VALUES (
    v_caller_org_id,
    NULL,
    v_caller_uid,
    v_caller_role,
    'membership',
    v_target.id,
    'membership.updated',
    pg_catalog.jsonb_build_object(
      'target_user_id', v_target.user_id,
      'role', v_target.role,
      'is_active', v_target.is_active,
      'branch_ids', v_before_branches
    ),
    pg_catalog.jsonb_build_object(
      'target_user_id', v_target.user_id,
      'role', p_role,
      'is_active', p_is_active,
      'branch_ids', v_after_branches
    ),
    pg_catalog.jsonb_build_object(
      'caller_membership_id', v_caller_membership_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'membershipId', v_target.id,
    'organizationId', v_caller_org_id,
    'targetUserId', v_target.user_id,
    'role', p_role,
    'isActive', p_is_active,
    'branchIds', v_after_branches
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_manage_membership(uuid, text, uuid[], boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_manage_membership(uuid, text, uuid[], boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. fn_upsert_branch: Org Admin creates or updates branches within own organization
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_upsert_branch(
  p_branch_id uuid,
  p_code text,
  p_name text,
  p_is_active boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_uid uuid;
  v_caller_org_id uuid;
  v_caller_role text;
  v_clean_code text;
  v_clean_name text;
  v_existing public.branches%ROWTYPE;
  v_saved public.branches%ROWTYPE;
BEGIN
  v_caller_uid := auth.uid();
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.'
      USING ERRCODE = '28000';
  END IF;

  SELECT om.organization_id, om.role
    INTO v_caller_org_id, v_caller_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_caller_uid
    AND om.is_active = true
  LIMIT 1;

  IF v_caller_org_id IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Active organization membership required.'
      USING ERRCODE = '42501';
  END IF;

  IF v_caller_role <> 'org_admin' THEN
    RAISE EXCEPTION 'FORBIDDEN: Only an active organization administrator can manage branches.'
      USING ERRCODE = '42501';
  END IF;

  v_clean_code := pg_catalog.btrim(COALESCE(p_code, ''));
  v_clean_name := pg_catalog.btrim(COALESCE(p_name, ''));

  IF v_clean_code !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid branch code format.'
      USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.char_length(v_clean_name) < 1 OR pg_catalog.char_length(v_clean_name) > 120 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Branch name must be between 1 and 120 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF p_is_active IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Branch active flag is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_branch_id IS NULL THEN
    BEGIN
      INSERT INTO public.branches (organization_id, code, name, is_active)
      VALUES (v_caller_org_id, v_clean_code, v_clean_name, p_is_active)
      RETURNING * INTO v_saved;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'INVALID_STATE: Branch code "%" already exists in this organization.', v_clean_code
          USING ERRCODE = 'P0001';
    END;

    INSERT INTO public.audit_logs (
      organization_id,
      branch_id,
      actor_id,
      actor_role,
      entity_type,
      entity_id,
      action,
      before_state,
      after_state
    )
    VALUES (
      v_caller_org_id,
      v_saved.id,
      v_caller_uid,
      v_caller_role,
      'branch',
      v_saved.id,
      'branch.created',
      NULL,
      pg_catalog.jsonb_build_object(
        'code', v_saved.code,
        'name', v_saved.name,
        'is_active', v_saved.is_active
      )
    );
  ELSE
    SELECT b.*
      INTO v_existing
    FROM public.branches b
    WHERE b.organization_id = v_caller_org_id
      AND b.id = p_branch_id
    FOR UPDATE;

    -- Re-verify caller remains an active org_admin post-lock
    IF NOT EXISTS (
      SELECT 1
      FROM public.organization_memberships om
      WHERE om.organization_id = v_caller_org_id
        AND om.user_id = v_caller_uid
        AND om.role = 'org_admin'
        AND om.is_active = true
    ) THEN
      RAISE EXCEPTION 'FORBIDDEN: Caller administrator privileges are no longer active.'
        USING ERRCODE = '42501';
    END IF;

    IF v_existing.id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Branch not found in this organization.'
        USING ERRCODE = 'P0002';
    END IF;

    BEGIN
      UPDATE public.branches
      SET code = v_clean_code,
          name = v_clean_name,
          is_active = p_is_active,
          updated_at = pg_catalog.now()
      WHERE organization_id = v_caller_org_id
        AND id = v_existing.id
      RETURNING * INTO v_saved;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'INVALID_STATE: Branch code "%" already exists in this organization.', v_clean_code
          USING ERRCODE = 'P0001';
    END;

    INSERT INTO public.audit_logs (
      organization_id,
      branch_id,
      actor_id,
      actor_role,
      entity_type,
      entity_id,
      action,
      before_state,
      after_state
    )
    VALUES (
      v_caller_org_id,
      v_saved.id,
      v_caller_uid,
      v_caller_role,
      'branch',
      v_saved.id,
      'branch.updated',
      pg_catalog.jsonb_build_object(
        'code', v_existing.code,
        'name', v_existing.name,
        'is_active', v_existing.is_active
      ),
      pg_catalog.jsonb_build_object(
        'code', v_saved.code,
        'name', v_saved.name,
        'is_active', v_saved.is_active
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'branchId', v_saved.id,
    'organizationId', v_saved.organization_id,
    'code', v_saved.code,
    'name', v_saved.name,
    'isActive', v_saved.is_active
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_upsert_branch(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_upsert_branch(uuid, text, text, boolean) TO authenticated;
