-- Stage 12 (continued): create/edit/execute proposals. Execution creates ONLY
-- an internal APPROVED document, revalidates all live conditions, and is
-- idempotent. A failed execution is recorded and commits EXECUTION_FAILED.

CREATE OR REPLACE FUNCTION private.validate_proposal_payload(
  p_org uuid,
  p_proposal_type text,
  p_target_branch_id uuid,
  p_source_branch_id uuid,
  p_payload jsonb
)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_product_id uuid;
  v_qty integer;
  v_cost bigint;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_total bigint := 0;
  v_supplier_id uuid;
BEGIN
  IF p_payload IS NULL OR pg_catalog.jsonb_typeof(p_payload) <> 'object' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Payload must be a JSON object.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_typeof(p_payload -> 'lines') <> 'array'
     OR pg_catalog.jsonb_array_length(p_payload -> 'lines') = 0
     OR pg_catalog.jsonb_array_length(p_payload -> 'lines') > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Payload must contain between 1 and 200 line items.'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.branches b
    WHERE b.organization_id = p_org AND b.id = p_target_branch_id AND b.is_active = true
  ) THEN
    RAISE EXCEPTION 'PRECONDITION_FAILED: Target branch is inactive or invalid.' USING ERRCODE = 'P0001';
  END IF;

  IF p_proposal_type = 'TRANSFER_PROPOSAL' THEN
    IF p_source_branch_id IS NULL OR p_source_branch_id = p_target_branch_id THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Distinct source branch is required.' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.branches b
      WHERE b.organization_id = p_org AND b.id = p_source_branch_id AND b.is_active = true
    ) THEN
      RAISE EXCEPTION 'PRECONDITION_FAILED: Source branch is inactive or invalid.' USING ERRCODE = 'P0001';
    END IF;
  ELSIF p_proposal_type = 'INTERNAL_PO_PROPOSAL' THEN
    IF p_source_branch_id IS NOT NULL THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: PO proposals must not name a source branch.'
        USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_supplier_id := (p_payload ->> 'supplierId')::uuid;
    EXCEPTION WHEN OTHERS THEN
      v_supplier_id := NULL;
    END;
    IF v_supplier_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.suppliers s
      WHERE s.organization_id = p_org AND s.id = v_supplier_id AND s.is_active = true
    ) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Active supplier is required for PO proposals.'
        USING ERRCODE = '22023';
    END IF;
  ELSE
    RAISE EXCEPTION 'VALIDATION_ERROR: Unsupported proposal type.' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_payload -> 'lines') LOOP
    BEGIN
      v_product_id := (v_item ->> 'productId')::uuid;
      v_qty := (v_item ->> 'quantity')::integer;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Invalid productId or quantity in proposal line.'
        USING ERRCODE = '22023';
    END;
    IF v_product_id IS NULL OR v_qty IS NULL OR v_qty < 1 OR v_qty > 1000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Each line requires a valid product and positive quantity.'
        USING ERRCODE = '22023';
    END IF;
    IF v_product_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Duplicate product lines are not allowed in proposals.'
        USING ERRCODE = '22023';
    END IF;
    v_seen := pg_catalog.array_append(v_seen, v_product_id);

    IF NOT EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.organization_id = p_org AND p.id = v_product_id AND p.is_active = true
    ) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Active product is required in proposal lines.'
        USING ERRCODE = '22023';
    END IF;

    IF p_proposal_type = 'INTERNAL_PO_PROPOSAL' THEN
      BEGIN
        v_cost := (v_item ->> 'unitCostMinor')::bigint;
      EXCEPTION WHEN OTHERS THEN
        v_cost := NULL;
      END;
      IF v_cost IS NULL OR v_cost < 0 OR v_cost > 9007199254740991 THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: Non-negative minor unit cost is required.'
          USING ERRCODE = '22023';
      END IF;
      IF (v_cost::numeric * v_qty::numeric) > 9007199254740991 THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: Monetary line overflow.' USING ERRCODE = '22023';
      END IF;
      v_total := v_total + (v_cost * v_qty);
      IF v_total > 9007199254740991 THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: Monetary total overflow.' USING ERRCODE = '22023';
      END IF;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.validate_proposal_payload(uuid, text, uuid, uuid, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.validate_proposal_payload(uuid, text, uuid, uuid, jsonb)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_create_proposal(
  p_proposal_type text,
  p_target_branch_id uuid,
  p_source_branch_id uuid,
  p_payload jsonb,
  p_rationale text,
  p_evidence jsonb,
  p_agent_run_id uuid,
  p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(p_target_branch_id, ARRAY['org_admin','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_hash char(64);
  v_req_hash char(64);
  v_proposal_id uuid;
  v_expires_at timestamptz;
  v_idem_key text := NULLIF(pg_catalog.btrim(COALESCE(p_idempotency_key, '')), '');
  v_idem_id uuid;
  v_idem public.idempotency_keys%ROWTYPE;
  v_body jsonb;
BEGIN
  IF p_target_branch_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Target branch is required.' USING ERRCODE = '22023';
  END IF;
  IF p_rationale IS NULL OR pg_catalog.btrim(p_rationale) = '' OR pg_catalog.char_length(pg_catalog.btrim(p_rationale)) > 2000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Rationale is required (max 2000 chars).' USING ERRCODE = '22023';
  END IF;
  IF p_proposal_type = 'TRANSFER_PROPOSAL' AND (
       p_source_branch_id IS NULL OR p_source_branch_id = p_target_branch_id
       OR NOT private.has_branch_access(v_org, p_source_branch_id)
     ) THEN
    RAISE EXCEPTION 'FORBIDDEN: Invalid or unauthorized source branch.' USING ERRCODE = '42501';
  END IF;
  IF p_agent_run_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.agent_runs ar
    WHERE ar.organization_id = v_org AND ar.id = p_agent_run_id
  ) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Agent run does not belong to this organization.'
      USING ERRCODE = '22023';
  END IF;
  IF p_evidence IS NOT NULL AND pg_catalog.jsonb_typeof(p_evidence) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Evidence references must be a JSON array.' USING ERRCODE = '22023';
  END IF;

  PERFORM private.validate_proposal_payload(
    v_org, p_proposal_type, p_target_branch_id, p_source_branch_id, p_payload
  );

  IF p_idempotency_key IS NOT NULL THEN
    IF v_idem_key IS NULL OR pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
    END IF;
    v_req_hash := private.request_hash(pg_catalog.jsonb_build_object(
      'proposalType', p_proposal_type,
      'targetBranchId', p_target_branch_id,
      'sourceBranchId', p_source_branch_id,
      'payload', p_payload,
      'rationale', pg_catalog.btrim(p_rationale),
      'evidence', COALESCE(p_evidence, '[]'::jsonb),
      'agentRunId', p_agent_run_id
    ));
    INSERT INTO public.idempotency_keys (
      organization_id, operation, idempotency_key, actor_id, request_hash, status
    )
    VALUES (
      v_org, 'create_proposal', v_idem_key, v_uid, v_req_hash, 'IN_PROGRESS'
    )
    ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
    RETURNING id INTO v_idem_id;

    IF v_idem_id IS NULL THEN
      SELECT * INTO v_idem
      FROM public.idempotency_keys
      WHERE organization_id = v_org AND operation = 'create_proposal' AND idempotency_key = v_idem_key;

      IF v_idem.request_hash <> v_req_hash THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Idempotency key reused with a different proposal payload.'
          USING ERRCODE = 'P0001';
      END IF;
      IF v_idem.status <> 'COMPLETED' OR v_idem.response_body IS NULL THEN
        RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Proposal creation with this idempotency key is still in progress or incomplete.'
          USING ERRCODE = 'P0001';
      END IF;
      RETURN v_idem.response_body;
    END IF;
  END IF;

  v_hash := private.request_hash(p_payload);
  v_expires_at := pg_catalog.now() + interval '24 hours';

  INSERT INTO public.proposals (
    organization_id, proposal_type, target_branch_id, source_branch_id,
    status, current_version, current_payload_hash, agent_run_id, requested_by,
    expires_at
  )
  VALUES (
    v_org, p_proposal_type, p_target_branch_id, p_source_branch_id,
    'PENDING_REVIEW', 1, v_hash, p_agent_run_id, v_uid, v_expires_at
  )
  RETURNING id INTO v_proposal_id;

  INSERT INTO public.proposal_versions (
    organization_id, proposal_id, version_number, payload_json, payload_hash,
    rationale_summary, evidence_refs, edited_by
  )
  VALUES (
    v_org, v_proposal_id, 1, p_payload, v_hash, pg_catalog.btrim(p_rationale),
    COALESCE(p_evidence, '[]'::jsonb), v_uid
  );

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state, metadata
  )
  VALUES (
    v_org, p_target_branch_id, v_uid, v_ctx ->> 'role', 'proposal', v_proposal_id,
    'proposal.created',
    pg_catalog.jsonb_build_object('type', p_proposal_type, 'version', 1, 'payloadHash', v_hash::text),
    pg_catalog.jsonb_build_object('agentRunId', p_agent_run_id)
  );

  v_body := pg_catalog.jsonb_build_object(
    'ok', true,
    'proposalId', v_proposal_id,
    'status', 'PENDING_REVIEW',
    'version', 1,
    'payloadHash', v_hash::text,
    'expiresAt', v_expires_at
  );

  IF v_idem_id IS NOT NULL THEN
    UPDATE public.idempotency_keys
    SET status = 'COMPLETED', response_status = 200, response_body = v_body
    WHERE id = v_idem_id;
  END IF;

  RETURN v_body;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_create_proposal(text, uuid, uuid, jsonb, text, jsonb, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_create_proposal(text, uuid, uuid, jsonb, text, jsonb, uuid, text)
  TO authenticated;

-- Editing any payload increments version, recomputes hash and invalidates approval.
CREATE OR REPLACE FUNCTION public.fn_edit_proposal(
  p_proposal_id uuid,
  p_expected_version integer,
  p_payload jsonb,
  p_rationale text,
  p_evidence jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_proposal public.proposals%ROWTYPE;
  v_hash char(64);
  v_next integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.' USING ERRCODE = '28000';
  END IF;
  SELECT om.organization_id, om.role INTO v_org, v_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_uid AND om.is_active = true LIMIT 1;
  IF v_org IS NULL OR v_role NOT IN ('org_admin','procurement_manager','branch_manager') THEN
    RAISE EXCEPTION 'FORBIDDEN: Role cannot edit proposals.' USING ERRCODE = '42501';
  END IF;
  IF p_expected_version IS NULL OR p_expected_version < 1 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Expected version is required.' USING ERRCODE = '22023';
  END IF;
  IF p_rationale IS NULL OR pg_catalog.btrim(p_rationale) = '' OR pg_catalog.char_length(pg_catalog.btrim(p_rationale)) > 2000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Rationale is required (max 2000 chars).' USING ERRCODE = '22023';
  END IF;
  IF p_evidence IS NOT NULL AND pg_catalog.jsonb_typeof(p_evidence) <> 'array' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Evidence references must be a JSON array.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_proposal FROM public.proposals
  WHERE organization_id = v_org AND id = p_proposal_id FOR UPDATE;
  IF v_proposal.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Proposal not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_role = 'procurement_manager' AND v_proposal.proposal_type <> 'INTERNAL_PO_PROPOSAL' THEN
    RAISE EXCEPTION 'FORBIDDEN: Procurement managers may only edit internal PO proposals.'
      USING ERRCODE = '42501';
  END IF;
  IF v_role = 'branch_manager' AND (
       v_proposal.proposal_type <> 'TRANSFER_PROPOSAL'
       OR NOT private.has_branch_access(v_org, v_proposal.source_branch_id)
     ) THEN
    RAISE EXCEPTION 'FORBIDDEN: Cannot edit this proposal.' USING ERRCODE = '42501';
  END IF;

  IF v_proposal.status = 'EXPIRED'
     OR (v_proposal.status IN ('PENDING_REVIEW','APPROVED','EXECUTION_FAILED')
         AND pg_catalog.now() >= v_proposal.expires_at) THEN
    IF v_proposal.status <> 'EXPIRED' THEN
      UPDATE public.proposals
      SET status = 'EXPIRED', updated_at = pg_catalog.now()
      WHERE id = v_proposal.id;
      INSERT INTO public.audit_logs (
        organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
        action, before_state, after_state, metadata
      )
      VALUES (
        v_org, v_proposal.target_branch_id, v_uid, v_role, 'proposal', v_proposal.id,
        'proposal.expired',
        pg_catalog.jsonb_build_object('status', v_proposal.status),
        pg_catalog.jsonb_build_object('status', 'EXPIRED'),
        pg_catalog.jsonb_build_object('trigger', 'edit_check')
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'PROPOSAL_EXPIRED',
      'proposalId', v_proposal.id,
      'status', 'EXPIRED',
      'expiresAt', v_proposal.expires_at
    );
  END IF;

  IF v_proposal.status IN ('REJECTED','EXECUTED') THEN
    RAISE EXCEPTION 'INVALID_STATE: Proposal is in a terminal state.'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_proposal.current_version <> p_expected_version THEN
    RAISE EXCEPTION 'STALE_STATE: Proposal version changed concurrently.'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM private.validate_proposal_payload(
    v_org, v_proposal.proposal_type, v_proposal.target_branch_id, v_proposal.source_branch_id, p_payload
  );

  v_hash := private.request_hash(p_payload);
  v_next := v_proposal.current_version + 1;
  INSERT INTO public.proposal_versions (
    organization_id, proposal_id, version_number, payload_json, payload_hash,
    rationale_summary, evidence_refs, edited_by
  )
  VALUES (
    v_org, v_proposal.id, v_next, p_payload, v_hash, pg_catalog.btrim(p_rationale),
    COALESCE(p_evidence, '[]'::jsonb), v_uid
  );

  UPDATE public.proposals
  SET status = 'PENDING_REVIEW',
      current_version = v_next,
      current_payload_hash = v_hash,
      last_edited_by = v_uid,
      approved_by = NULL,
      approved_at = NULL,
      failure_reason = NULL,
      updated_at = pg_catalog.now()
  WHERE id = v_proposal.id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state
  )
  VALUES (
    v_org, v_proposal.target_branch_id, v_uid, v_role, 'proposal', v_proposal.id,
    'proposal.edited',
    pg_catalog.jsonb_build_object(
      'status', v_proposal.status,
      'version', v_proposal.current_version,
      'payloadHash', v_proposal.current_payload_hash::text
    ),
    pg_catalog.jsonb_build_object(
      'status', 'PENDING_REVIEW',
      'version', v_next,
      'payloadHash', v_hash::text
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'proposalId', v_proposal.id,
    'status', 'PENDING_REVIEW',
    'version', v_next,
    'payloadHash', v_hash::text
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_edit_proposal(uuid, integer, jsonb, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_edit_proposal(uuid, integer, jsonb, text, jsonb) TO authenticated;

-- Execute an APPROVED proposal into a single internal APPROVED document.
CREATE OR REPLACE FUNCTION public.fn_execute_proposal(
  p_proposal_id uuid,
  p_version integer,
  p_payload_hash text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_proposal public.proposals%ROWTYPE;
  v_version public.proposal_versions%ROWTYPE;
  v_payload jsonb;
  v_idem_key text := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_idem_id uuid;
  v_idem public.idempotency_keys%ROWTYPE;
  v_req_hash char(64);
  v_exec_id uuid;
  v_doc_type text;
  v_doc_id uuid;
  v_org_row public.organizations%ROWTYPE;
  v_item jsonb;
  v_product_id uuid;
  v_qty integer;
  v_cost bigint;
  v_live_cost bigint;
  v_line bigint;
  v_total bigint := 0;
  v_available integer;
  v_seen uuid[] := ARRAY[]::uuid[];
  v_creator uuid;
  v_supplier_id uuid;
  v_err text;
  v_body jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.' USING ERRCODE = '28000';
  END IF;
  SELECT om.organization_id, om.role INTO v_org, v_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_uid AND om.is_active = true LIMIT 1;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Active membership required.' USING ERRCODE = '42501';
  END IF;
  IF v_role NOT IN ('org_admin','procurement_manager','branch_manager') THEN
    RAISE EXCEPTION 'FORBIDDEN: Role cannot execute proposals.' USING ERRCODE = '42501';
  END IF;
  IF p_version IS NULL OR p_version < 1 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Proposal version is required.' USING ERRCODE = '22023';
  END IF;
  IF p_payload_hash IS NULL OR pg_catalog.btrim(p_payload_hash) = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Payload hash is required.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_proposal FROM public.proposals
  WHERE organization_id = v_org AND id = p_proposal_id FOR UPDATE;
  IF v_proposal.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Proposal not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_role = 'procurement_manager' AND v_proposal.proposal_type <> 'INTERNAL_PO_PROPOSAL' THEN
    RAISE EXCEPTION 'FORBIDDEN: Procurement managers may only execute internal PO proposals.'
      USING ERRCODE = '42501';
  END IF;
  IF v_role = 'branch_manager'
     AND (v_proposal.proposal_type <> 'TRANSFER_PROPOSAL'
          OR NOT private.has_branch_access(v_org, v_proposal.source_branch_id)) THEN
    RAISE EXCEPTION 'FORBIDDEN: No access to execute this proposal.' USING ERRCODE = '42501';
  END IF;

  v_req_hash := private.request_hash(pg_catalog.jsonb_build_object(
    'proposalId', p_proposal_id,
    'version', p_version,
    'payloadHash', pg_catalog.btrim(p_payload_hash)
  ));

  INSERT INTO public.idempotency_keys (
    organization_id, operation, idempotency_key, actor_id, request_hash, status
  )
  VALUES (
    v_org, 'execute_proposal', v_idem_key, v_uid, v_req_hash, 'IN_PROGRESS'
  )
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org AND operation = 'execute_proposal' AND idempotency_key = v_idem_key;

    IF v_idem.request_hash <> v_req_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Idempotency key reused for different execution parameters.'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_idem.status <> 'COMPLETED' OR v_idem.response_body IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Execution with this idempotency key is still in progress or incomplete.'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_idem.response_body;
  END IF;

  IF v_proposal.status = 'EXPIRED'
     OR (v_proposal.status IN ('PENDING_REVIEW','APPROVED','EXECUTION_FAILED')
         AND pg_catalog.now() >= v_proposal.expires_at) THEN
    IF v_proposal.status <> 'EXPIRED' THEN
      UPDATE public.proposals
      SET status = 'EXPIRED', updated_at = pg_catalog.now()
      WHERE id = v_proposal.id;
      INSERT INTO public.audit_logs (
        organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
        action, before_state, after_state, metadata
      )
      VALUES (
        v_org, v_proposal.target_branch_id, v_uid, v_role, 'proposal', v_proposal.id,
        'proposal.expired',
        pg_catalog.jsonb_build_object('status', v_proposal.status),
        pg_catalog.jsonb_build_object('status', 'EXPIRED'),
        pg_catalog.jsonb_build_object('trigger', 'execute_check')
      );
    END IF;
    v_body := pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'PROPOSAL_EXPIRED',
      'proposalId', v_proposal.id,
      'status', 'EXPIRED',
      'expiresAt', v_proposal.expires_at
    );
    UPDATE public.idempotency_keys
    SET status = 'COMPLETED', response_status = 409, response_body = v_body
    WHERE id = v_idem_id;
    RETURN v_body;
  END IF;

  IF v_proposal.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only an APPROVED proposal can be executed.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_version
  FROM public.proposal_versions
  WHERE organization_id = v_org AND proposal_id = v_proposal.id AND version_number = p_version;
  IF v_version.id IS NULL
     OR v_version.payload_hash::text <> pg_catalog.btrim(p_payload_hash)
     OR v_version.version_number <> v_proposal.current_version
     OR v_version.payload_hash <> v_proposal.current_payload_hash THEN
    RAISE EXCEPTION 'STALE_STATE: Payload changed after approval.' USING ERRCODE = 'P0001';
  END IF;

  IF v_proposal.approved_by IS NULL
     OR v_proposal.approved_by = v_proposal.requested_by
     OR (v_proposal.last_edited_by IS NOT NULL AND v_proposal.approved_by = v_proposal.last_edited_by) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Valid independent approval is required.'
      USING ERRCODE = 'P0001';
  END IF;

  v_payload := v_version.payload_json;
  IF pg_catalog.jsonb_typeof(v_payload -> 'lines') <> 'array'
     OR pg_catalog.jsonb_array_length(v_payload -> 'lines') = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Payload must contain at least one line.'
      USING ERRCODE = '22023';
  END IF;

  v_creator := COALESCE(v_proposal.last_edited_by, v_proposal.requested_by);

  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM public.branches b
      WHERE b.organization_id = v_org AND b.id = v_proposal.target_branch_id AND b.is_active = true
      FOR SHARE
    ) THEN
      RAISE EXCEPTION 'PRECONDITION_FAILED: Target branch is no longer active.' USING ERRCODE = 'P0001';
    END IF;

    IF v_proposal.proposal_type = 'TRANSFER_PROPOSAL' THEN
      v_doc_type := 'TRANSFER';
      IF NOT EXISTS (
        SELECT 1 FROM public.branches b
        WHERE b.organization_id = v_org AND b.id = v_proposal.source_branch_id AND b.is_active = true
        FOR SHARE
      ) THEN
        RAISE EXCEPTION 'PRECONDITION_FAILED: Source branch is no longer active.' USING ERRCODE = 'P0001';
      END IF;

      -- Sort productIds deterministically to lock branch_stock without deadlocks.
      FOR v_item IN
        SELECT elem
        FROM pg_catalog.jsonb_array_elements(v_payload -> 'lines') AS elem
        ORDER BY (elem ->> 'productId')::uuid ASC
      LOOP
        v_product_id := (v_item ->> 'productId')::uuid;
        v_qty := (v_item ->> 'quantity')::integer;
        IF v_product_id IS NULL OR v_qty IS NULL OR v_qty < 1 OR v_qty > 1000000 THEN
          RAISE EXCEPTION 'VALIDATION_ERROR: Invalid transfer line.' USING ERRCODE = '22023';
        END IF;
        IF v_product_id = ANY(v_seen) THEN
          RAISE EXCEPTION 'VALIDATION_ERROR: Duplicate product in transfer lines.' USING ERRCODE = '22023';
        END IF;
        v_seen := pg_catalog.array_append(v_seen, v_product_id);

        IF NOT EXISTS (
          SELECT 1 FROM public.products p
          WHERE p.organization_id = v_org AND p.id = v_product_id AND p.is_active = true
          FOR SHARE
        ) THEN
          RAISE EXCEPTION 'PRECONDITION_FAILED: Product is no longer active.' USING ERRCODE = 'P0001';
        END IF;

        SELECT bs.available_qty INTO v_available
        FROM public.branch_stock bs
        WHERE bs.organization_id = v_org
          AND bs.branch_id = v_proposal.source_branch_id
          AND bs.product_id = v_product_id
        FOR UPDATE;
        IF COALESCE(v_available, 0) < v_qty THEN
          RAISE EXCEPTION 'INSUFFICIENT_STOCK: Live stock (%) no longer covers proposed quantity (%).',
            COALESCE(v_available, 0), v_qty
            USING ERRCODE = 'P0001';
        END IF;
      END LOOP;

      INSERT INTO public.transfers (
        organization_id, source_branch_id, destination_branch_id, status,
        source_proposal_id, created_by, approved_by, approved_at
      )
      VALUES (
        v_org, v_proposal.source_branch_id, v_proposal.target_branch_id, 'APPROVED',
        v_proposal.id, v_creator, v_proposal.approved_by, v_proposal.approved_at
      )
      RETURNING id INTO v_doc_id;

      FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_payload -> 'lines') LOOP
        INSERT INTO public.transfer_items (organization_id, transfer_id, product_id, quantity)
        VALUES (
          v_org, v_doc_id, (v_item ->> 'productId')::uuid, (v_item ->> 'quantity')::integer
        );
      END LOOP;
    ELSE
      v_doc_type := 'PURCHASE_ORDER';
      SELECT * INTO v_org_row FROM public.organizations WHERE id = v_org;
      v_supplier_id := (v_payload ->> 'supplierId')::uuid;
      IF v_supplier_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.suppliers s
        WHERE s.organization_id = v_org AND s.id = v_supplier_id AND s.is_active = true
        FOR SHARE
      ) THEN
        RAISE EXCEPTION 'PRECONDITION_FAILED: Supplier is no longer active.' USING ERRCODE = 'P0001';
      END IF;

      FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_payload -> 'lines') LOOP
        v_product_id := (v_item ->> 'productId')::uuid;
        v_qty := (v_item ->> 'quantity')::integer;
        v_cost := (v_item ->> 'unitCostMinor')::bigint;
        IF v_product_id IS NULL OR v_qty IS NULL OR v_qty < 1 OR v_qty > 1000000 OR v_cost IS NULL OR v_cost < 0 THEN
          RAISE EXCEPTION 'VALIDATION_ERROR: Invalid PO line.' USING ERRCODE = '22023';
        END IF;
        IF v_product_id = ANY(v_seen) THEN
          RAISE EXCEPTION 'VALIDATION_ERROR: Duplicate product in PO lines.' USING ERRCODE = '22023';
        END IF;
        v_seen := pg_catalog.array_append(v_seen, v_product_id);

        IF NOT EXISTS (
          SELECT 1 FROM public.products p
          WHERE p.organization_id = v_org AND p.id = v_product_id AND p.is_active = true
          FOR SHARE
        ) THEN
          RAISE EXCEPTION 'PRECONDITION_FAILED: Product is no longer active.' USING ERRCODE = 'P0001';
        END IF;

        SELECT sp.default_unit_cost_minor INTO v_live_cost
        FROM public.supplier_products sp
        WHERE sp.organization_id = v_org
          AND sp.supplier_id = v_supplier_id
          AND sp.product_id = v_product_id
          AND sp.is_active = true
        FOR SHARE;
        IF v_live_cost IS NULL THEN
          RAISE EXCEPTION 'PRECONDITION_FAILED: Product is no longer mapped to this active supplier.'
            USING ERRCODE = 'P0001';
        END IF;
        IF v_live_cost <> v_cost THEN
          RAISE EXCEPTION 'PRECONDITION_FAILED: Supplier unit cost changed from % to %.',
            v_cost, v_live_cost
            USING ERRCODE = 'P0001';
        END IF;

        IF (v_cost::numeric * v_qty::numeric) > 9007199254740991 THEN
          RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
        END IF;
        v_line := v_cost * v_qty;
        IF v_total + v_line > 9007199254740991 THEN
          RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
        END IF;
        v_total := v_total + v_line;
      END LOOP;

      INSERT INTO public.purchase_orders (
        organization_id, supplier_id, destination_branch_id, status, is_internal_only,
        currency_code, currency_minor_units, total_minor, source_proposal_id, created_by,
        approved_by, approved_at
      )
      VALUES (
        v_org, v_supplier_id, v_proposal.target_branch_id, 'APPROVED', true,
        v_org_row.currency_code, v_org_row.currency_minor_units, v_total, v_proposal.id,
        v_creator, v_proposal.approved_by, v_proposal.approved_at
      )
      RETURNING id INTO v_doc_id;

      FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_payload -> 'lines') LOOP
        v_qty := (v_item ->> 'quantity')::integer;
        v_cost := (v_item ->> 'unitCostMinor')::bigint;
        INSERT INTO public.purchase_order_items (
          organization_id, purchase_order_id, product_id, ordered_qty,
          unit_cost_minor, line_total_minor
        )
        VALUES (
          v_org, v_doc_id, (v_item ->> 'productId')::uuid, v_qty, v_cost, v_cost * v_qty
        );
      END LOOP;
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0001' OR SQLSTATE 'P0002' OR SQLSTATE '22023' OR SQLSTATE '22P02' THEN
    v_err := SQLERRM;
    INSERT INTO public.proposal_executions (
      organization_id, proposal_id, version_number, payload_hash, executed_by,
      status, failure_reason, idempotency_key
    )
    VALUES (
      v_org, v_proposal.id, v_version.version_number, v_version.payload_hash, v_uid,
      'FAILED', v_err, v_idem_key
    );

    UPDATE public.proposals
    SET status = 'EXECUTION_FAILED', failure_reason = v_err, updated_at = pg_catalog.now()
    WHERE id = v_proposal.id;

    INSERT INTO public.audit_logs (
      organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
      action, before_state, after_state, metadata
    )
    VALUES (
      v_org, v_proposal.target_branch_id, v_uid, v_role, 'proposal', v_proposal.id,
      'proposal.execution_failed',
      pg_catalog.jsonb_build_object('status', 'APPROVED'),
      pg_catalog.jsonb_build_object('status', 'EXECUTION_FAILED', 'failureReason', v_err),
      pg_catalog.jsonb_build_object(
        'version', v_version.version_number,
        'payloadHash', v_version.payload_hash::text,
        'idempotencyKey', v_idem_key
      )
    );

    v_body := pg_catalog.jsonb_build_object(
      'ok', false,
      'code', CASE
        WHEN v_err LIKE 'INSUFFICIENT_STOCK:%' THEN 'INSUFFICIENT_STOCK'
        WHEN v_err LIKE 'VALIDATION_ERROR:%' THEN 'VALIDATION_ERROR'
        ELSE 'PRECONDITION_FAILED'
      END,
      'proposalId', v_proposal.id,
      'status', 'EXECUTION_FAILED',
      'failureReason', v_err
    );

    UPDATE public.idempotency_keys
    SET status = 'COMPLETED', response_status = 422, response_body = v_body
    WHERE id = v_idem_id;

    RETURN v_body;
  END;

  INSERT INTO public.proposal_executions (
    organization_id, proposal_id, version_number, payload_hash, executed_by,
    status, created_document_type, created_document_id, idempotency_key
  )
  VALUES (
    v_org, v_proposal.id, v_version.version_number, v_version.payload_hash, v_uid,
    'SUCCEEDED', v_doc_type, v_doc_id, v_idem_key
  )
  RETURNING id INTO v_exec_id;

  UPDATE public.proposals
  SET status = 'EXECUTED', failure_reason = NULL, updated_at = pg_catalog.now()
  WHERE id = v_proposal.id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_proposal.target_branch_id, v_uid, v_role, 'proposal', v_proposal.id,
    'proposal.executed',
    pg_catalog.jsonb_build_object('status', 'APPROVED'),
    pg_catalog.jsonb_build_object('status', 'EXECUTED', 'documentType', v_doc_type, 'documentId', v_doc_id),
    pg_catalog.jsonb_build_object(
      'executionId', v_exec_id, 'version', v_version.version_number,
      'payloadHash', v_version.payload_hash::text, 'idempotencyKey', v_idem_key
    )
  );

  v_body := pg_catalog.jsonb_build_object(
    'ok', true,
    'proposalId', v_proposal.id,
    'status', 'EXECUTED',
    'documentType', v_doc_type,
    'documentId', v_doc_id,
    'version', v_version.version_number,
    'payloadHash', v_version.payload_hash::text
  );

  UPDATE public.idempotency_keys
  SET status = 'COMPLETED', response_status = 200, response_body = v_body
  WHERE id = v_idem_id;

  RETURN v_body;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_execute_proposal(uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_execute_proposal(uuid, integer, text, text) TO authenticated;
