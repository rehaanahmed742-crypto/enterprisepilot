-- Stage 08: Inter-branch transfer state machine. Approval never moves stock;
-- dispatch moves source available -> destination in-transit; receipt moves
-- destination in-transit -> destination available (DEC-007, DEC-009, BR-TRF-*).
-- The proposals FK is added by the Stage 12 migration once proposals exist.

CREATE TABLE public.transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  source_branch_id uuid NOT NULL,
  destination_branch_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN (
    'DRAFT','REQUESTED','APPROVED','DISPATCHED','RECEIVED','REJECTED','CANCELLED'
  )),
  source_proposal_id uuid NULL,
  created_by uuid NOT NULL REFERENCES public.user_profiles(id),
  last_edited_by uuid NULL REFERENCES public.user_profiles(id),
  approved_by uuid NULL REFERENCES public.user_profiles(id),
  approved_at timestamptz NULL,
  dispatched_by uuid NULL REFERENCES public.user_profiles(id),
  dispatched_at timestamptz NULL,
  received_by uuid NULL REFERENCES public.user_profiles(id),
  received_at timestamptz NULL,
  rejected_by uuid NULL REFERENCES public.user_profiles(id),
  rejected_at timestamptz NULL,
  rejection_reason text NULL,
  cancelled_by uuid NULL REFERENCES public.user_profiles(id),
  cancelled_at timestamptz NULL,
  cancellation_reason text NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, source_branch_id) REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_branch_id) REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  CHECK (source_branch_id <> destination_branch_id),
  CHECK (approved_by IS NULL OR (
    approved_by <> created_by AND (last_edited_by IS NULL OR approved_by <> last_edited_by)
  )),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, source_proposal_id)
);
CREATE INDEX idx_transfers_org_status
  ON public.transfers (organization_id, status, source_branch_id, destination_branch_id);
CREATE TRIGGER trg_transfers_updated_at
  BEFORE UPDATE ON public.transfers FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.transfer_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  transfer_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity >= 1 AND quantity <= 1000000000),
  FOREIGN KEY (organization_id, transfer_id) REFERENCES public.transfers(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id) REFERENCES public.products(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, transfer_id, product_id)
);

REVOKE ALL ON TABLE public.transfers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.transfer_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.transfers TO authenticated;
GRANT SELECT ON TABLE public.transfer_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transfers TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.transfer_items TO service_role;

ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfers FORCE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transfer_items FORCE ROW LEVEL SECURITY;

CREATE POLICY transfers_select_scoped ON public.transfers
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = transfers.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR (
            cm.role = 'branch_manager'
            AND (
              private.has_branch_access(transfers.organization_id, transfers.source_branch_id)
              OR private.has_branch_access(transfers.organization_id, transfers.destination_branch_id)
            )
          )
        )
    )
  );
CREATE POLICY transfer_items_select_scoped ON public.transfer_items
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.transfers t
      WHERE t.organization_id = transfer_items.organization_id
        AND t.id = transfer_items.transfer_id
    )
  );

-- Allow destination/source branch managers to see transfer audit rows affecting their branch.
DROP POLICY IF EXISTS audit_logs_select_scoped ON public.audit_logs;
CREATE POLICY audit_logs_select_scoped ON public.audit_logs
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = audit_logs.organization_id
        AND (
          cm.role IN ('org_admin', 'read_only_analyst')
          OR (
            cm.role = 'procurement_manager'
            AND audit_logs.entity_type IN (
              'product','branch_stock','stock_ledger',
              'supplier','supplier_product','purchase_order','goods_receipt',
              'transfer','proposal','agent_run'
            )
          )
          OR (
            cm.role = 'branch_manager'
            AND (
              (
                audit_logs.branch_id IS NOT NULL
                AND private.has_branch_access(audit_logs.organization_id, audit_logs.branch_id)
              )
              OR (
                audit_logs.entity_type = 'transfer'
                AND EXISTS (
                  SELECT 1 FROM public.transfers t
                  WHERE t.organization_id = audit_logs.organization_id
                    AND t.id = audit_logs.entity_id
                    AND (
                      private.has_branch_access(t.organization_id, t.source_branch_id)
                      OR private.has_branch_access(t.organization_id, t.destination_branch_id)
                    )
                )
              )
            )
          )
        )
    )
  );

-- ---------------------------------------------------------------------------
-- RPC: create a DRAFT transfer (Source OR Dest branch access for branch_manager)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_create_transfer(
  p_source_branch_id uuid,
  p_destination_branch_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','branch_manager','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_item jsonb;
  v_merged_items jsonb;
  v_product_id uuid;
  v_qty_big bigint;
  v_qty integer;
  v_transfer_id uuid;
  v_branch_count integer;
BEGIN
  IF p_source_branch_id IS NULL OR p_destination_branch_id IS NULL
     OR p_source_branch_id = p_destination_branch_id THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Source and destination must be distinct branches.'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_typeof(p_items) <> 'array'
     OR pg_catalog.jsonb_array_length(p_items) = 0
     OR pg_catalog.jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Between 1 and 200 transfer items are required.'
      USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)::integer INTO v_branch_count
  FROM public.branches b
  WHERE b.organization_id = v_org
    AND b.id IN (p_source_branch_id, p_destination_branch_id)
    AND b.is_active = true;
  IF v_branch_count <> 2 THEN
    RAISE EXCEPTION 'NOT_FOUND: Both branches must be active in this organization.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_role = 'branch_manager'
     AND NOT private.has_branch_access(v_org, p_source_branch_id)
     AND NOT private.has_branch_access(v_org, p_destination_branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: Branch manager must hold access to source or destination branch.'
      USING ERRCODE = '42501';
  END IF;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR (v_item ->> 'productId') IS NULL
       OR (v_item ->> 'quantity') IS NULL
       OR (v_item ->> 'quantity') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Each line requires a product and positive whole quantity.'
        USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_product_id := (v_item ->> 'productId')::uuid;
      v_qty_big := (v_item ->> 'quantity')::bigint;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Invalid productId or quantity format.'
        USING ERRCODE = '22023';
    END;
    IF v_qty_big < 1 OR v_qty_big > 1000000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Quantity must be between 1 and 1000000000.'
        USING ERRCODE = '22023';
    END IF;
    v_qty := v_qty_big::integer;
  END LOOP;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('productId', pid::text, 'quantity', qty_sum)
    ORDER BY pid ASC
  )
  INTO v_merged_items
  FROM (
    SELECT (item ->> 'productId')::uuid AS pid,
           pg_catalog.sum((item ->> 'quantity')::bigint) AS qty_sum
    FROM pg_catalog.jsonb_array_elements(p_items) AS item
    GROUP BY 1
  ) merged;

  INSERT INTO public.transfers (
    organization_id, source_branch_id, destination_branch_id, status, created_by
  )
  VALUES (v_org, p_source_branch_id, p_destination_branch_id, 'DRAFT', v_uid)
  RETURNING id INTO v_transfer_id;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_merged_items) LOOP
    v_product_id := (v_item ->> 'productId')::uuid;
    IF (v_item ->> 'quantity')::bigint > 1000000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Combined quantity exceeds bounds.' USING ERRCODE = '22023';
    END IF;
    v_qty := (v_item ->> 'quantity')::integer;
    IF NOT EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.organization_id = v_org AND p.id = v_product_id AND p.is_active = true
    ) THEN
      RAISE EXCEPTION 'NOT_FOUND: Active product not found in this organization.'
        USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.transfer_items (organization_id, transfer_id, product_id, quantity)
    VALUES (v_org, v_transfer_id, v_product_id, v_qty);
  END LOOP;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state
  )
  VALUES (
    v_org, p_source_branch_id, v_uid, v_role, 'transfer', v_transfer_id, 'transfer.created',
    pg_catalog.jsonb_build_object(
      'sourceBranchId', p_source_branch_id, 'destinationBranchId', p_destination_branch_id,
      'status', 'DRAFT'
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'transferId', v_transfer_id, 'status', 'DRAFT', 'version', 1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_create_transfer(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_create_transfer(uuid, uuid, jsonb) TO authenticated;

-- DRAFT -> REQUESTED
CREATE OR REPLACE FUNCTION public.fn_submit_transfer(p_transfer_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','branch_manager','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_transfer public.transfers%ROWTYPE;
  v_branch_count integer;
BEGIN
  SELECT * INTO v_transfer FROM public.transfers
  WHERE organization_id = v_org AND id = p_transfer_id FOR UPDATE;
  IF v_transfer.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Transfer not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_role = 'branch_manager'
     AND NOT private.has_branch_access(v_org, v_transfer.source_branch_id)
     AND NOT private.has_branch_access(v_org, v_transfer.destination_branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: No access to either transfer branch.' USING ERRCODE = '42501';
  END IF;
  IF v_transfer.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only DRAFT transfers can be submitted.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT pg_catalog.count(*)::integer INTO v_branch_count
  FROM public.branches b
  WHERE b.organization_id = v_org
    AND b.id IN (v_transfer.source_branch_id, v_transfer.destination_branch_id)
    AND b.is_active = true;
  IF v_branch_count <> 2 THEN
    RAISE EXCEPTION 'INVALID_STATE: Both transfer branches must remain active.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.transfer_items ti
    WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: Transfer has no items.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.transfer_items ti
    JOIN public.products p ON p.organization_id = ti.organization_id AND p.id = ti.product_id
    WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id AND p.is_active = false
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: Inactive product cannot be submitted for transfer.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.transfers
  SET status = 'REQUESTED', last_edited_by = v_uid, version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_transfer.id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state
  )
  VALUES (
    v_org, v_transfer.source_branch_id, v_uid, v_role, 'transfer', v_transfer.id,
    'transfer.submitted',
    pg_catalog.jsonb_build_object('status', 'DRAFT'),
    pg_catalog.jsonb_build_object('status', 'REQUESTED')
  );

  RETURN pg_catalog.jsonb_build_object(
    'transferId', v_transfer.id, 'status', 'REQUESTED', 'version', v_transfer.version + 1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_submit_transfer(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_submit_transfer(uuid) TO authenticated;

-- REQUESTED -> APPROVED / REJECTED with strict no-self-approval and advisory availability check
CREATE OR REPLACE FUNCTION public.fn_approve_transfer(
  p_transfer_id uuid,
  p_decision boolean,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','branch_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_transfer public.transfers%ROWTYPE;
  v_new_status text;
  v_item record;
  v_available integer;
  v_branch_count integer;
  v_item_count integer;
  v_clean_reason text := NULLIF(pg_catalog.btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF p_decision IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Decision is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_transfer FROM public.transfers
  WHERE organization_id = v_org AND id = p_transfer_id FOR UPDATE;
  IF v_transfer.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Transfer not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_role = 'branch_manager'
     AND NOT private.has_branch_access(v_org, v_transfer.source_branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the source branch manager may approve.' USING ERRCODE = '42501';
  END IF;
  IF v_transfer.status <> 'REQUESTED' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only REQUESTED transfers can be approved or rejected.'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_uid = v_transfer.created_by OR v_uid = v_transfer.last_edited_by THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: A requester or editor cannot approve this transfer.'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_decision = false AND v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A rejection reason is required.' USING ERRCODE = '22023';
  END IF;

  IF p_decision THEN
    SELECT pg_catalog.count(*)::integer INTO v_branch_count
    FROM public.branches b
    WHERE b.organization_id = v_org
      AND b.id IN (v_transfer.source_branch_id, v_transfer.destination_branch_id)
      AND b.is_active = true;
    IF v_branch_count <> 2 THEN
      RAISE EXCEPTION 'INVALID_STATE: Both transfer branches must remain active at approval.'
        USING ERRCODE = 'P0001';
    END IF;

    v_item_count := 0;
    -- Advisory stock check (no pre-dispatch reservation per DEC-009).
    FOR v_item IN
      SELECT ti.product_id, ti.quantity
      FROM public.transfer_items ti
      WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id
      ORDER BY ti.product_id ASC
    LOOP
      v_item_count := v_item_count + 1;
      IF NOT EXISTS (
        SELECT 1 FROM public.products p
        WHERE p.organization_id = v_org AND p.id = v_item.product_id AND p.is_active = true
      ) THEN
        RAISE EXCEPTION 'INVALID_STATE: Inactive product cannot be approved for transfer.'
          USING ERRCODE = 'P0001';
      END IF;
      SELECT bs.available_qty INTO v_available
      FROM public.branch_stock bs
      WHERE bs.organization_id = v_org
        AND bs.branch_id = v_transfer.source_branch_id
        AND bs.product_id = v_item.product_id;
      IF COALESCE(v_available, 0) < v_item.quantity THEN
        RAISE EXCEPTION 'INSUFFICIENT_STOCK: Source branch lacks % unit(s) for product %.',
          v_item.quantity, v_item.product_id USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
    IF v_item_count = 0 THEN
      RAISE EXCEPTION 'INVALID_STATE: Transfer has no items.' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  v_new_status := CASE WHEN p_decision THEN 'APPROVED' ELSE 'REJECTED' END;

  UPDATE public.transfers
  SET status = v_new_status,
      approved_by = CASE WHEN p_decision THEN v_uid ELSE NULL END,
      approved_at = CASE WHEN p_decision THEN pg_catalog.now() ELSE NULL END,
      rejected_by = CASE WHEN p_decision THEN NULL ELSE v_uid END,
      rejected_at = CASE WHEN p_decision THEN NULL ELSE pg_catalog.now() END,
      rejection_reason = CASE WHEN p_decision THEN NULL ELSE v_clean_reason END,
      version = version + 1,
      updated_at = pg_catalog.now()
  WHERE id = v_transfer.id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_transfer.source_branch_id, v_uid, v_role, 'transfer', v_transfer.id,
    CASE WHEN p_decision THEN 'transfer.approved' ELSE 'transfer.rejected' END,
    pg_catalog.jsonb_build_object('status', 'REQUESTED'),
    pg_catalog.jsonb_build_object('status', v_new_status),
    pg_catalog.jsonb_build_object('reason', v_clean_reason)
  );

  RETURN pg_catalog.jsonb_build_object(
    'transferId', v_transfer.id, 'status', v_new_status, 'version', v_transfer.version + 1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_approve_transfer(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_approve_transfer(uuid, boolean, text) TO authenticated;

-- Cancellation from DRAFT / REQUESTED / APPROVED only (no stock movement)
CREATE OR REPLACE FUNCTION public.fn_cancel_transfer(p_transfer_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','branch_manager','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_transfer public.transfers%ROWTYPE;
BEGIN
  IF p_reason IS NULL OR pg_catalog.btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Cancellation reason is required.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_transfer FROM public.transfers
  WHERE organization_id = v_org AND id = p_transfer_id FOR UPDATE;
  IF v_transfer.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Transfer not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_transfer.status NOT IN ('DRAFT','REQUESTED','APPROVED') THEN
    RAISE EXCEPTION 'INVALID_STATE: Dispatched or terminal transfers cannot be cancelled.'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_role = 'procurement_manager'
     AND (v_transfer.created_by <> v_uid OR v_transfer.status NOT IN ('DRAFT','REQUESTED')) THEN
    RAISE EXCEPTION 'FORBIDDEN: Procurement manager may cancel only own DRAFT or REQUESTED transfers.'
      USING ERRCODE = '42501';
  END IF;
  IF v_role = 'branch_manager'
     AND NOT private.has_branch_access(v_org, v_transfer.source_branch_id)
     AND NOT (
       private.has_branch_access(v_org, v_transfer.destination_branch_id)
       AND v_uid = v_transfer.created_by
     ) THEN
    RAISE EXCEPTION 'FORBIDDEN: No access to cancel this transfer.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.transfers
  SET status = 'CANCELLED', cancelled_by = v_uid, cancelled_at = pg_catalog.now(),
      cancellation_reason = pg_catalog.btrim(p_reason),
      version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_transfer.id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_transfer.source_branch_id, v_uid, v_role, 'transfer', v_transfer.id,
    'transfer.cancelled',
    pg_catalog.jsonb_build_object('status', v_transfer.status),
    pg_catalog.jsonb_build_object('status', 'CANCELLED'),
    pg_catalog.jsonb_build_object('reason', pg_catalog.btrim(p_reason))
  );

  RETURN pg_catalog.jsonb_build_object(
    'transferId', v_transfer.id, 'status', 'CANCELLED', 'version', v_transfer.version + 1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_cancel_transfer(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cancel_transfer(uuid, text) TO authenticated;

-- APPROVED -> DISPATCHED: source available -> destination in-transit
CREATE OR REPLACE FUNCTION public.fn_dispatch_transfer(
  p_transfer_id uuid,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','branch_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_transfer public.transfers%ROWTYPE;
  v_idem_key text := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_request_hash char(64);
  v_idem_id uuid;
  v_existing_idem public.idempotency_keys%ROWTYPE;
  v_item record;
  v_lock_row record;
  v_available integer;
  v_ledger_id uuid;
  v_ledger_ids uuid[] := ARRAY[]::uuid[];
  v_branch_count integer;
  v_item_count integer := 0;
  v_result jsonb;
BEGIN
  IF p_transfer_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Transfer ID is required.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_transfer FROM public.transfers
  WHERE id = p_transfer_id AND organization_id = v_org FOR UPDATE;
  IF v_transfer.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Transfer not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT private.has_branch_access(v_org, v_transfer.source_branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: No access to the source branch.' USING ERRCODE = '42501';
  END IF;

  v_request_hash := private.request_hash(pg_catalog.jsonb_build_object(
    'transferId', p_transfer_id, 'action', 'dispatch'
  ));
  INSERT INTO public.idempotency_keys (
    organization_id, operation, idempotency_key, actor_id, request_hash, status
  )
  VALUES (v_org, 'dispatch_transfer', v_idem_key, v_uid, v_request_hash, 'IN_PROGRESS')
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org AND operation = 'dispatch_transfer'
      AND idempotency_key = v_idem_key;
    IF v_existing_idem.request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Key already used for a different request.'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_existing_idem.status <> 'COMPLETED' OR v_existing_idem.response_body IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Operation with this idempotency key is still in progress or incomplete.'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_existing_idem.response_body;
  END IF;

  IF v_transfer.status <> 'APPROVED' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only APPROVED transfers can be dispatched.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT pg_catalog.count(*)::integer INTO v_branch_count
  FROM public.branches b
  WHERE b.organization_id = v_org
    AND b.id IN (v_transfer.source_branch_id, v_transfer.destination_branch_id)
    AND b.is_active = true;
  IF v_branch_count <> 2 THEN
    RAISE EXCEPTION 'INVALID_STATE: Both transfer branches must be active at dispatch.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Ensure destination branch_stock rows exist, then lock both source & dest
  -- branch_stock rows in global (branch_id ASC, product_id ASC) order to avoid AB-BA deadlocks.
  FOR v_item IN
    SELECT ti.product_id, ti.quantity
    FROM public.transfer_items ti
    WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id
    ORDER BY ti.product_id ASC
  LOOP
    v_item_count := v_item_count + 1;
    IF NOT EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.organization_id = v_org AND p.id = v_item.product_id AND p.is_active = true
    ) THEN
      RAISE EXCEPTION 'INVALID_STATE: Inactive product cannot be dispatched.' USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.branch_stock (organization_id, branch_id, product_id, available_qty, in_transit_qty)
    VALUES (v_org, v_transfer.destination_branch_id, v_item.product_id, 0, 0)
    ON CONFLICT (organization_id, branch_id, product_id) DO NOTHING;
  END LOOP;
  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'INVALID_STATE: Transfer has no items.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_lock_row IN
    SELECT bs.id
    FROM public.branch_stock bs
    JOIN public.transfer_items ti
      ON ti.organization_id = bs.organization_id AND ti.product_id = bs.product_id
    WHERE bs.organization_id = v_org
      AND ti.transfer_id = v_transfer.id
      AND bs.branch_id IN (v_transfer.source_branch_id, v_transfer.destination_branch_id)
    ORDER BY bs.branch_id ASC, bs.product_id ASC
    FOR UPDATE OF bs
  LOOP
    NULL;
  END LOOP;

  FOR v_item IN
    SELECT ti.product_id, ti.quantity
    FROM public.transfer_items ti
    WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id
    ORDER BY ti.product_id ASC
  LOOP
    SELECT bs.available_qty INTO v_available
    FROM public.branch_stock bs
    WHERE bs.organization_id = v_org
      AND bs.branch_id = v_transfer.source_branch_id
      AND bs.product_id = v_item.product_id;

    IF COALESCE(v_available, 0) < v_item.quantity THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK: Product % has only % available unit(s).',
        v_item.product_id, COALESCE(v_available, 0) USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  FOR v_item IN
    SELECT ti.product_id, ti.quantity
    FROM public.transfer_items ti
    WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id
    ORDER BY ti.product_id ASC
  LOOP
    UPDATE public.branch_stock
    SET available_qty = available_qty - v_item.quantity, updated_at = pg_catalog.now()
    WHERE organization_id = v_org
      AND branch_id = v_transfer.source_branch_id
      AND product_id = v_item.product_id;

    INSERT INTO public.stock_ledger (
      organization_id, branch_id, product_id, available_delta, in_transit_delta,
      reason_code, source_type, source_id, actor_id
    )
    VALUES (
      v_org, v_transfer.source_branch_id, v_item.product_id, -v_item.quantity, 0,
      'TRANSFER_OUT', 'TRANSFER', v_transfer.id, v_uid
    )
    RETURNING id INTO v_ledger_id;
    v_ledger_ids := v_ledger_ids || v_ledger_id;

    UPDATE public.branch_stock
    SET in_transit_qty = in_transit_qty + v_item.quantity, updated_at = pg_catalog.now()
    WHERE organization_id = v_org
      AND branch_id = v_transfer.destination_branch_id
      AND product_id = v_item.product_id;

    INSERT INTO public.stock_ledger (
      organization_id, branch_id, product_id, available_delta, in_transit_delta,
      reason_code, source_type, source_id, actor_id
    )
    VALUES (
      v_org, v_transfer.destination_branch_id, v_item.product_id, 0, v_item.quantity,
      'IN_TRANSIT', 'TRANSFER', v_transfer.id, v_uid
    )
    RETURNING id INTO v_ledger_id;
    v_ledger_ids := v_ledger_ids || v_ledger_id;
  END LOOP;

  UPDATE public.transfers
  SET status = 'DISPATCHED', dispatched_by = v_uid, dispatched_at = pg_catalog.now(),
      version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_transfer.id;

  v_result := pg_catalog.jsonb_build_object(
    'transferId', v_transfer.id,
    'status', 'DISPATCHED',
    'version', v_transfer.version + 1,
    'ledgerEntryIds', v_ledger_ids
  );

  UPDATE public.idempotency_keys
  SET status = 'COMPLETED', response_status = 200, response_body = v_result
  WHERE id = v_idem_id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_transfer.source_branch_id, v_uid, v_role, 'transfer', v_transfer.id,
    'transfer.dispatched',
    pg_catalog.jsonb_build_object('status', 'APPROVED'),
    pg_catalog.jsonb_build_object('status', 'DISPATCHED'),
    pg_catalog.jsonb_build_object('idempotencyKey', v_idem_key)
  );

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_dispatch_transfer(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_dispatch_transfer(uuid, text) TO authenticated;

-- DISPATCHED -> RECEIVED: destination in-transit -> destination available
CREATE OR REPLACE FUNCTION public.fn_receive_transfer(
  p_transfer_id uuid,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','branch_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_transfer public.transfers%ROWTYPE;
  v_idem_key text := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_request_hash char(64);
  v_idem_id uuid;
  v_existing_idem public.idempotency_keys%ROWTYPE;
  v_item record;
  v_in_transit integer;
  v_ledger_id uuid;
  v_ledger_ids uuid[] := ARRAY[]::uuid[];
  v_item_count integer := 0;
  v_result jsonb;
BEGIN
  IF p_transfer_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Transfer ID is required.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_transfer FROM public.transfers
  WHERE id = p_transfer_id AND organization_id = v_org FOR UPDATE;
  IF v_transfer.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Transfer not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT private.has_branch_access(v_org, v_transfer.destination_branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: No access to the destination branch.' USING ERRCODE = '42501';
  END IF;

  v_request_hash := private.request_hash(pg_catalog.jsonb_build_object(
    'transferId', p_transfer_id, 'action', 'receive'
  ));
  INSERT INTO public.idempotency_keys (
    organization_id, operation, idempotency_key, actor_id, request_hash, status
  )
  VALUES (v_org, 'receive_transfer', v_idem_key, v_uid, v_request_hash, 'IN_PROGRESS')
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org AND operation = 'receive_transfer'
      AND idempotency_key = v_idem_key;
    IF v_existing_idem.request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Key already used for a different request.'
        USING ERRCODE = 'P0001';
    END IF;
    IF v_existing_idem.status <> 'COMPLETED' OR v_existing_idem.response_body IS NULL THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Operation with this idempotency key is still in progress or incomplete.'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_existing_idem.response_body;
  END IF;

  IF v_transfer.status <> 'DISPATCHED' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only DISPATCHED transfers can be received.'
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN
    SELECT ti.product_id, ti.quantity
    FROM public.transfer_items ti
    WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id
    ORDER BY ti.product_id ASC
  LOOP
    v_item_count := v_item_count + 1;
    SELECT bs.in_transit_qty INTO v_in_transit
    FROM public.branch_stock bs
    WHERE bs.organization_id = v_org
      AND bs.branch_id = v_transfer.destination_branch_id
      AND bs.product_id = v_item.product_id
    FOR UPDATE;
    IF COALESCE(v_in_transit, 0) < v_item.quantity THEN
      RAISE EXCEPTION 'PRECONDITION_FAILED: In-transit quantity is insufficient for product %.',
        v_item.product_id USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF v_item_count = 0 THEN
    RAISE EXCEPTION 'INVALID_STATE: Transfer has no items.' USING ERRCODE = 'P0001';
  END IF;

  FOR v_item IN
    SELECT ti.product_id, ti.quantity
    FROM public.transfer_items ti
    WHERE ti.organization_id = v_org AND ti.transfer_id = v_transfer.id
    ORDER BY ti.product_id ASC
  LOOP
    UPDATE public.branch_stock
    SET in_transit_qty = in_transit_qty - v_item.quantity,
        available_qty = available_qty + v_item.quantity,
        updated_at = pg_catalog.now()
    WHERE organization_id = v_org
      AND branch_id = v_transfer.destination_branch_id
      AND product_id = v_item.product_id;

    INSERT INTO public.stock_ledger (
      organization_id, branch_id, product_id, available_delta, in_transit_delta,
      reason_code, source_type, source_id, actor_id
    )
    VALUES (
      v_org, v_transfer.destination_branch_id, v_item.product_id, v_item.quantity, -v_item.quantity,
      'TRANSFER_IN', 'TRANSFER', v_transfer.id, v_uid
    )
    RETURNING id INTO v_ledger_id;
    v_ledger_ids := v_ledger_ids || v_ledger_id;
  END LOOP;

  UPDATE public.transfers
  SET status = 'RECEIVED', received_by = v_uid, received_at = pg_catalog.now(),
      version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_transfer.id;

  v_result := pg_catalog.jsonb_build_object(
    'transferId', v_transfer.id,
    'status', 'RECEIVED',
    'version', v_transfer.version + 1,
    'ledgerEntryIds', v_ledger_ids
  );

  UPDATE public.idempotency_keys
  SET status = 'COMPLETED', response_status = 200, response_body = v_result
  WHERE id = v_idem_id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_transfer.destination_branch_id, v_uid, v_role, 'transfer', v_transfer.id,
    'transfer.received',
    pg_catalog.jsonb_build_object('status', 'DISPATCHED'),
    pg_catalog.jsonb_build_object('status', 'RECEIVED'),
    pg_catalog.jsonb_build_object('idempotencyKey', v_idem_key)
  );

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_receive_transfer(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_receive_transfer(uuid, text) TO authenticated;
