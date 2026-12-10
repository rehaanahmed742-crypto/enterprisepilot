-- Stage 06 follow-up repairs (idempotency replay guard, sign checks, FOR SHARE product lock)
-- Does not alter previously applied 20261210000100_stage06_inventory.sql.

CREATE OR REPLACE FUNCTION public.fn_record_stock_movement(
  p_branch_id uuid,
  p_product_id uuid,
  p_delta integer,
  p_reason_code text,
  p_source_id uuid,
  p_idempotency_key text,
  p_notes text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(p_branch_id, ARRAY['org_admin','branch_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_clean_notes text := NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), '');
  v_idem_key text := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_request_hash char(64);
  v_idem_id uuid;
  v_existing_idem public.idempotency_keys%ROWTYPE;
  v_product public.products%ROWTYPE;
  v_stock public.branch_stock%ROWTYPE;
  v_new_qty_big bigint;
  v_new_qty integer;
  v_ledger_id uuid;
  v_source_type text;
  v_reverses_id uuid;
  v_result jsonb;
BEGIN
  IF p_branch_id IS NULL OR p_product_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Branch and product are required.' USING ERRCODE = '22023';
  END IF;
  IF p_delta IS NULL OR p_delta = 0 OR p_delta < -1000000000 OR p_delta > 1000000000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Adjustment must be a non-zero whole unit within bounds.'
      USING ERRCODE = '22023';
  END IF;
  IF p_reason_code IS NULL OR p_reason_code NOT IN ('INITIAL_LOAD','CYCLE_COUNT','DAMAGE_WRITE_OFF','REVERSAL') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid adjustment reason.' USING ERRCODE = '22023';
  END IF;
  IF p_reason_code = 'DAMAGE_WRITE_OFF' AND p_delta > 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Damage write-offs must reduce stock (negative quantity).'
      USING ERRCODE = '22023';
  END IF;
  IF p_reason_code = 'INITIAL_LOAD' AND p_delta < 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Initial load / stock receiving must be positive.'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_source_id IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Source reference is required.' USING ERRCODE = '22023';
  END IF;
  IF v_clean_notes IS NOT NULL AND pg_catalog.char_length(v_clean_notes) > 1000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Notes must be 1000 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  v_request_hash := private.request_hash(pg_catalog.jsonb_build_object(
    'branchId', p_branch_id, 'productId', p_product_id, 'delta', p_delta,
    'reason', p_reason_code, 'sourceId', p_source_id, 'notes', COALESCE(v_clean_notes, '')
  ));

  INSERT INTO public.idempotency_keys (
    organization_id, operation, idempotency_key, actor_id, request_hash, status
  )
  VALUES (v_org, 'stock_movement', v_idem_key, v_uid, v_request_hash, 'IN_PROGRESS')
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org
      AND operation = 'stock_movement'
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

  SELECT * INTO v_product
  FROM public.products
  WHERE organization_id = v_org AND id = p_product_id AND is_active = true
  FOR SHARE;

  IF v_product.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Active product not found in this organization.' USING ERRCODE = 'P0002';
  END IF;

  IF p_reason_code = 'REVERSAL' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.stock_ledger sl
      WHERE sl.organization_id = v_org
        AND sl.branch_id = p_branch_id
        AND sl.product_id = p_product_id
        AND sl.id = p_source_id
    ) THEN
      RAISE EXCEPTION 'NOT_FOUND: Target stock ledger entry not found for reversal.'
        USING ERRCODE = 'P0002';
    END IF;
    v_source_type := 'REVERSAL';
    v_reverses_id := p_source_id;
  ELSE
    v_source_type := 'MANUAL_ADJUSTMENT';
    v_reverses_id := NULL;
  END IF;

  INSERT INTO public.branch_stock (organization_id, branch_id, product_id, available_qty, in_transit_qty)
  VALUES (v_org, p_branch_id, p_product_id, 0, 0)
  ON CONFLICT (organization_id, branch_id, product_id) DO NOTHING;

  SELECT * INTO v_stock
  FROM public.branch_stock
  WHERE organization_id = v_org AND branch_id = p_branch_id AND product_id = p_product_id
  FOR UPDATE;

  v_new_qty_big := v_stock.available_qty::bigint + p_delta::bigint;
  IF v_new_qty_big < 0 THEN
    RAISE EXCEPTION 'INSUFFICIENT_STOCK: Adjustment would produce negative available stock.'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_new_qty_big > 1000000000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Resulting stock quantity exceeds safe bounds.'
      USING ERRCODE = '22023';
  END IF;
  v_new_qty := v_new_qty_big::integer;

  UPDATE public.branch_stock
  SET available_qty = v_new_qty, updated_at = pg_catalog.now()
  WHERE id = v_stock.id;

  INSERT INTO public.stock_ledger (
    organization_id, branch_id, product_id, available_delta, in_transit_delta,
    reason_code, source_type, source_id, reverses_ledger_entry_id, actor_id, notes
  )
  VALUES (
    v_org, p_branch_id, p_product_id, p_delta, 0,
    p_reason_code, v_source_type, p_source_id, v_reverses_id, v_uid, v_clean_notes
  )
  RETURNING id INTO v_ledger_id;

  v_result := pg_catalog.jsonb_build_object(
    'ledgerEntryId', v_ledger_id,
    'productId', v_product.id,
    'branchId', p_branch_id,
    'availableQty', v_new_qty,
    'inTransitQty', v_stock.in_transit_qty
  );

  UPDATE public.idempotency_keys
  SET status = 'COMPLETED', response_status = 200, response_body = v_result
  WHERE id = v_idem_id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, p_branch_id, v_uid, v_role, 'stock_ledger', v_ledger_id,
    'stock.movement_recorded',
    pg_catalog.jsonb_build_object('availableQty', v_stock.available_qty),
    pg_catalog.jsonb_build_object('availableQty', v_new_qty, 'ledgerEntryId', v_ledger_id),
    pg_catalog.jsonb_build_object(
      'reasonCode', p_reason_code, 'delta', p_delta, 'sku', v_product.sku,
      'sourceType', v_source_type, 'reversesLedgerEntryId', v_reverses_id
    )
  );

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_record_stock_movement(uuid, uuid, integer, text, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_stock_movement(uuid, uuid, integer, text, uuid, text, text)
  TO authenticated;
