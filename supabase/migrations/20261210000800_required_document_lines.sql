-- Corrective migration: reject SQL NULL collections and missing proposal lines.
-- PostgreSQL IF does not enter its body for NULL; <> therefore skipped validation.
-- CREATE OR REPLACE preserves the applied functions' existing ACLs.

-- Preserves existing function and grants; only the required-array guard changes.
CREATE OR REPLACE FUNCTION public.fn_record_sale(
  p_branch_id uuid,
  p_items jsonb,
  p_idempotency_key text,
  p_notes text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(p_branch_id, ARRAY['org_admin','branch_manager','sales_staff']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_clean_notes text := NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), '');
  v_idem_key text := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_org_row public.organizations%ROWTYPE;
  v_request_hash char(64);
  v_idem_id uuid;
  v_existing_idem public.idempotency_keys%ROWTYPE;
  v_item jsonb;
  v_product_id uuid;
  v_qty_big bigint;
  v_qty integer;
  v_merged_items jsonb;
  v_priced_items jsonb := '[]'::jsonb;
  v_unit_price bigint;
  v_line_total bigint;
  v_total bigint := 0;
  v_sale_id uuid;
  v_completed_at timestamptz;
  v_sale_item_id uuid;
  v_available integer;
  v_items_out jsonb := '[]'::jsonb;
  v_result jsonb;
BEGIN
  IF p_branch_id IS NULL OR pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A branch and at least one sale item are required.'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Too many sale items.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_clean_notes IS NOT NULL AND pg_catalog.char_length(v_clean_notes) > 1000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Notes must be 1000 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  -- Validate raw lines first, then normalize & merge duplicate productIds deterministically.
  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR (v_item ->> 'productId') IS NULL
       OR (v_item ->> 'quantity') IS NULL
       OR (v_item ->> 'quantity') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Each item requires a product and positive whole quantity.'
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

  SELECT * INTO v_org_row FROM public.organizations WHERE id = v_org;

  v_request_hash := private.request_hash(pg_catalog.jsonb_build_object(
    'branchId', p_branch_id, 'items', v_merged_items, 'notes', COALESCE(v_clean_notes, '')
  ));

  INSERT INTO public.idempotency_keys (
    organization_id, operation, idempotency_key, actor_id, request_hash, status
  )
  VALUES (v_org, 'record_sale', v_idem_key, v_uid, v_request_hash, 'IN_PROGRESS')
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org AND operation = 'record_sale'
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

  -- Lock every affected stock and product row in deterministic ascending product_id order.
  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_merged_items) LOOP
    v_product_id := (v_item ->> 'productId')::uuid;
    IF (v_item ->> 'quantity')::bigint > 1000000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Combined quantity per product exceeds bounds.'
        USING ERRCODE = '22023';
    END IF;
    v_qty := (v_item ->> 'quantity')::integer;

    PERFORM bs.id
    FROM public.branch_stock bs
    WHERE bs.organization_id = v_org AND bs.branch_id = p_branch_id AND bs.product_id = v_product_id
    FOR UPDATE;

    SELECT p.unit_price_minor INTO v_unit_price
    FROM public.products p
    WHERE p.organization_id = v_org AND p.id = v_product_id AND p.is_active = true
    FOR SHARE;

    IF v_unit_price IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Active product not found in this organization.'
        USING ERRCODE = 'P0002';
    END IF;

    IF (v_unit_price::numeric * v_qty::numeric) > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
    END IF;
    v_line_total := v_unit_price::bigint * v_qty::bigint;
    IF v_total + v_line_total > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
    END IF;
    v_total := v_total + v_line_total;

    SELECT bs.available_qty INTO v_available
    FROM public.branch_stock bs
    WHERE bs.organization_id = v_org AND bs.branch_id = p_branch_id AND bs.product_id = v_product_id;

    IF v_available IS NULL OR v_available < v_qty THEN
      RAISE EXCEPTION 'INSUFFICIENT_STOCK: Available quantity is insufficient for product %.',
        v_product_id USING ERRCODE = 'P0001';
    END IF;

    v_priced_items := v_priced_items || pg_catalog.jsonb_build_object(
      'productId', v_product_id::text,
      'quantity', v_qty,
      'unitPriceMinor', v_unit_price,
      'lineTotalMinor', v_line_total
    );
  END LOOP;

  INSERT INTO public.sales (
    organization_id, branch_id, status, currency_code, currency_minor_units,
    total_minor, created_by, idempotency_key
  )
  VALUES (
    v_org, p_branch_id, 'COMPLETED', v_org_row.currency_code, v_org_row.currency_minor_units,
    v_total, v_uid, v_idem_key
  )
  RETURNING id, completed_at INTO v_sale_id, v_completed_at;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_priced_items) LOOP
    v_product_id := (v_item ->> 'productId')::uuid;
    v_qty := (v_item ->> 'quantity')::integer;
    v_unit_price := (v_item ->> 'unitPriceMinor')::bigint;
    v_line_total := (v_item ->> 'lineTotalMinor')::bigint;

    INSERT INTO public.sale_items (
      organization_id, branch_id, sale_id, product_id, quantity, unit_price_minor, line_total_minor
    )
    VALUES (
      v_org, p_branch_id, v_sale_id, v_product_id, v_qty, v_unit_price, v_line_total
    )
    RETURNING id INTO v_sale_item_id;

    UPDATE public.branch_stock
    SET available_qty = available_qty - v_qty, updated_at = pg_catalog.now()
    WHERE organization_id = v_org AND branch_id = p_branch_id AND product_id = v_product_id;

    INSERT INTO public.stock_ledger (
      organization_id, branch_id, product_id, available_delta, in_transit_delta,
      reason_code, source_type, source_id, actor_id, notes
    )
    VALUES (
      v_org, p_branch_id, v_product_id, -v_qty, 0,
      'SALE', 'SALE', v_sale_item_id, v_uid, v_clean_notes
    );

    v_items_out := v_items_out || pg_catalog.jsonb_build_object(
      'saleItemId', v_sale_item_id,
      'productId', v_product_id,
      'quantity', v_qty,
      'unitPriceMinor', v_unit_price,
      'lineTotalMinor', v_line_total
    );
  END LOOP;

  v_result := pg_catalog.jsonb_build_object(
    'saleId', v_sale_id,
    'branchId', p_branch_id,
    'totalMinor', v_total,
    'currencyCode', v_org_row.currency_code,
    'currencyMinorUnits', v_org_row.currency_minor_units,
    'completedAt', v_completed_at,
    'items', v_items_out
  );

  UPDATE public.idempotency_keys
  SET status = 'COMPLETED', response_status = 200, response_body = v_result
  WHERE id = v_idem_id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state, metadata
  )
  VALUES (
    v_org, p_branch_id, v_uid, v_role, 'sale', v_sale_id, 'sale.completed',
    pg_catalog.jsonb_build_object('totalMinor', v_total, 'currencyCode', v_org_row.currency_code),
    pg_catalog.jsonb_build_object(
      'idempotencyKey', v_idem_key,
      'itemCount', pg_catalog.jsonb_array_length(v_merged_items)
    )
  );

  RETURN v_result;
END;
$$;

-- Preserves existing function and grants; only the required-array guard changes.
CREATE OR REPLACE FUNCTION public.fn_record_return(
  p_branch_id uuid,
  p_original_sale_id uuid,
  p_items jsonb,
  p_reason text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(p_branch_id, ARRAY['org_admin','branch_manager','sales_staff']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_clean_reason text := pg_catalog.btrim(COALESCE(p_reason, ''));
  v_idem_key text := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_request_hash char(64);
  v_idem_id uuid;
  v_existing_idem public.idempotency_keys%ROWTYPE;
  v_sale public.sales%ROWTYPE;
  v_item jsonb;
  v_merged_lines jsonb;
  v_sale_item_id uuid;
  v_sale_item public.sale_items%ROWTYPE;
  v_qty_big bigint;
  v_qty integer;
  v_condition text;
  v_prior_returned integer;
  v_requested_for_item bigint;
  v_eligible integer;
  v_refund bigint;
  v_total_refund bigint := 0;
  v_return_id uuid;
  v_completed_at timestamptz;
  v_return_item_id uuid;
  v_delta integer;
  v_reason_code text;
  v_items_out jsonb := '[]'::jsonb;
  v_result jsonb;
  v_prod_id uuid;
BEGIN
  IF p_branch_id IS NULL OR p_original_sale_id IS NULL
     OR pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_items) = 0
     OR pg_catalog.jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Sale, branch, and 1-200 return items are required.'
      USING ERRCODE = '22023';
  END IF;
  IF v_clean_reason = '' OR pg_catalog.char_length(v_clean_reason) > 1000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Return reason is required (1-1000 chars).' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
  END IF;

  -- Validate raw lines, then aggregate by (saleItemId, condition) deterministically.
  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR (v_item ->> 'saleItemId') IS NULL
       OR (v_item ->> 'quantity') IS NULL
       OR (v_item ->> 'quantity') !~ '^[0-9]+$'
       OR (v_item ->> 'condition') IS NULL
       OR (v_item ->> 'condition') NOT IN ('RESTOCKABLE','NON_RESTOCKABLE') THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Each return item requires saleItemId, positive quantity, and valid condition.'
        USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_sale_item_id := (v_item ->> 'saleItemId')::uuid;
      v_qty_big := (v_item ->> 'quantity')::bigint;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Invalid saleItemId or quantity format.'
        USING ERRCODE = '22023';
    END;
    IF v_qty_big < 1 OR v_qty_big > 1000000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Quantity must be between 1 and 1000000000.'
        USING ERRCODE = '22023';
    END IF;
    v_qty := v_qty_big::integer;
  END LOOP;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'saleItemId', sid::text,
      'condition', cond,
      'quantity', qty_sum
    )
    ORDER BY sid ASC, cond ASC
  )
  INTO v_merged_lines
  FROM (
    SELECT (item ->> 'saleItemId')::uuid AS sid,
           (item ->> 'condition') AS cond,
           pg_catalog.sum((item ->> 'quantity')::bigint) AS qty_sum
    FROM pg_catalog.jsonb_array_elements(p_items) AS item
    GROUP BY 1, 2
  ) merged;

  v_request_hash := private.request_hash(pg_catalog.jsonb_build_object(
    'branchId', p_branch_id,
    'saleId', p_original_sale_id,
    'items', v_merged_lines,
    'reason', v_clean_reason
  ));

  INSERT INTO public.idempotency_keys (
    organization_id, operation, idempotency_key, actor_id, request_hash, status
  )
  VALUES (v_org, 'record_return', v_idem_key, v_uid, v_request_hash, 'IN_PROGRESS')
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org AND operation = 'record_return'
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

  SELECT * INTO v_sale
  FROM public.sales
  WHERE organization_id = v_org AND branch_id = p_branch_id
    AND id = p_original_sale_id AND status = 'COMPLETED'
  FOR UPDATE;

  IF v_sale.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Completed sale not found in this branch.' USING ERRCODE = 'P0002';
  END IF;

  -- Lock target sale_items in deterministic ascending id order and check cumulative
  -- requested quantity per sale_item_id across both conditions.
  FOR v_sale_item_id, v_requested_for_item IN
    SELECT (line ->> 'saleItemId')::uuid AS sid,
           pg_catalog.sum((line ->> 'quantity')::bigint) AS total_req
    FROM pg_catalog.jsonb_array_elements(v_merged_lines) AS line
    GROUP BY 1
    ORDER BY 1 ASC
  LOOP
    IF v_requested_for_item > 1000000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Return quantity exceeds bounds.' USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_sale_item
    FROM public.sale_items si
    WHERE si.organization_id = v_org
      AND si.id = v_sale_item_id
      AND si.sale_id = p_original_sale_id
      AND si.branch_id = p_branch_id
    FOR UPDATE;

    IF v_sale_item.id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Sale item not found for this sale.' USING ERRCODE = 'P0002';
    END IF;

    SELECT COALESCE(pg_catalog.sum(ri.quantity), 0)::integer INTO v_prior_returned
    FROM public.return_items ri
    JOIN public.returns r ON r.organization_id = ri.organization_id AND r.id = ri.return_id
    WHERE ri.organization_id = v_org AND ri.sale_item_id = v_sale_item.id
      AND r.status = 'COMPLETED';

    v_eligible := v_sale_item.quantity - v_prior_returned;
    IF v_requested_for_item > v_eligible THEN
      RAISE EXCEPTION 'OVER_RETURN: Only % unit(s) remain eligible for sale item %.',
        v_eligible, v_sale_item.id USING ERRCODE = 'P0001';
    END IF;

    IF (v_sale_item.unit_price_minor::numeric * v_requested_for_item::numeric) > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
    END IF;
    v_refund := v_sale_item.unit_price_minor::bigint * v_requested_for_item;
    IF v_total_refund + v_refund > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
    END IF;
    v_total_refund := v_total_refund + v_refund;
  END LOOP;

  -- Ensure & lock branch_stock rows in ascending product_id order for RESTOCKABLE lines.
  FOR v_prod_id IN
    SELECT DISTINCT si.product_id
    FROM pg_catalog.jsonb_array_elements(v_merged_lines) AS line
    JOIN public.sale_items si
      ON si.organization_id = v_org AND si.id = (line ->> 'saleItemId')::uuid
    WHERE (line ->> 'condition') = 'RESTOCKABLE'
    ORDER BY 1 ASC
  LOOP
    INSERT INTO public.branch_stock (organization_id, branch_id, product_id, available_qty, in_transit_qty)
    VALUES (v_org, p_branch_id, v_prod_id, 0, 0)
    ON CONFLICT (organization_id, branch_id, product_id) DO NOTHING;

    PERFORM bs.id
    FROM public.branch_stock bs
    WHERE bs.organization_id = v_org AND bs.branch_id = p_branch_id AND bs.product_id = v_prod_id
    FOR UPDATE;
  END LOOP;

  INSERT INTO public.returns (
    organization_id, branch_id, original_sale_id, status, total_refund_minor,
    reason, created_by, idempotency_key
  )
  VALUES (
    v_org, p_branch_id, p_original_sale_id, 'COMPLETED', v_total_refund,
    v_clean_reason, v_uid, v_idem_key
  )
  RETURNING id, completed_at INTO v_return_id, v_completed_at;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_merged_lines) LOOP
    SELECT * INTO v_sale_item
    FROM public.sale_items si
    WHERE si.organization_id = v_org AND si.id = (v_item ->> 'saleItemId')::uuid
      AND si.sale_id = p_original_sale_id;

    v_qty := (v_item ->> 'quantity')::integer;
    v_condition := v_item ->> 'condition';
    v_refund := v_sale_item.unit_price_minor::bigint * v_qty::bigint;

    INSERT INTO public.return_items (
      organization_id, return_id, sale_item_id, product_id, quantity, condition,
      unit_price_minor, refund_amount_minor
    )
    VALUES (
      v_org, v_return_id, v_sale_item.id, v_sale_item.product_id, v_qty, v_condition,
      v_sale_item.unit_price_minor, v_refund
    )
    RETURNING id INTO v_return_item_id;

    IF v_condition = 'RESTOCKABLE' THEN
      v_delta := v_qty;
      v_reason_code := 'RETURN_RESTOCK';
      UPDATE public.branch_stock
      SET available_qty = available_qty + v_qty, updated_at = pg_catalog.now()
      WHERE organization_id = v_org AND branch_id = p_branch_id AND product_id = v_sale_item.product_id;
    ELSE
      v_delta := 0;
      v_reason_code := 'RETURN_DAMAGED';
    END IF;

    INSERT INTO public.stock_ledger (
      organization_id, branch_id, product_id, available_delta, in_transit_delta,
      reason_code, source_type, source_id, actor_id, notes
    )
    VALUES (
      v_org, p_branch_id, v_sale_item.product_id, v_delta, 0,
      v_reason_code, 'RETURN', v_return_item_id, v_uid, v_clean_reason
    );

    v_items_out := v_items_out || pg_catalog.jsonb_build_object(
      'returnItemId', v_return_item_id,
      'saleItemId', v_sale_item.id,
      'productId', v_sale_item.product_id,
      'quantity', v_qty,
      'condition', v_condition,
      'refundAmountMinor', v_refund
    );
  END LOOP;

  v_result := pg_catalog.jsonb_build_object(
    'returnId', v_return_id,
    'originalSaleId', p_original_sale_id,
    'branchId', p_branch_id,
    'totalRefundMinor', v_total_refund,
    'completedAt', v_completed_at,
    'items', v_items_out
  );

  UPDATE public.idempotency_keys
  SET status = 'COMPLETED', response_status = 200, response_body = v_result
  WHERE id = v_idem_id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state, metadata
  )
  VALUES (
    v_org, p_branch_id, v_uid, v_role, 'return', v_return_id, 'return.completed',
    pg_catalog.jsonb_build_object('totalRefundMinor', v_total_refund, 'originalSaleId', p_original_sale_id),
    pg_catalog.jsonb_build_object('idempotencyKey', v_idem_key, 'reason', v_clean_reason)
  );

  RETURN v_result;
END;
$$;

-- Preserves existing function and grants; only the required-array guard changes.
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
  IF pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array'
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

-- Preserves existing function and grants; only the required-array guard changes.
CREATE OR REPLACE FUNCTION public.fn_create_purchase_order(
  p_supplier_id uuid,
  p_destination_branch_id uuid,
  p_items jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(p_destination_branch_id, ARRAY['org_admin','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_org_row public.organizations%ROWTYPE;
  v_item jsonb;
  v_product_id uuid;
  v_qty_big bigint;
  v_qty integer;
  v_cost bigint;
  v_line bigint;
  v_total bigint := 0;
  v_po_id uuid;
  v_supplier_active boolean;
  v_seen_products uuid[] := ARRAY[]::uuid[];
BEGIN
  IF p_supplier_id IS NULL OR p_destination_branch_id IS NULL
     OR pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_items) = 0
     OR pg_catalog.jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Supplier, branch, and 1-200 items are required.' USING ERRCODE = '22023';
  END IF;

  SELECT is_active INTO v_supplier_active FROM public.suppliers
  WHERE organization_id = v_org AND id = p_supplier_id;
  IF v_supplier_active IS NOT TRUE THEN
    RAISE EXCEPTION 'NOT_FOUND: Active supplier not found in this organization.' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_org_row FROM public.organizations WHERE id = v_org;

  INSERT INTO public.purchase_orders (
    organization_id, supplier_id, destination_branch_id, status, is_internal_only,
    currency_code, currency_minor_units, total_minor, created_by
  )
  VALUES (
    v_org, p_supplier_id, p_destination_branch_id, 'DRAFT', true,
    v_org_row.currency_code, v_org_row.currency_minor_units, 0, v_uid
  )
  RETURNING id INTO v_po_id;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Invalid purchase order line.' USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_product_id := (v_item ->> 'productId')::uuid;
      v_qty_big := COALESCE(
        NULLIF(v_item ->> 'orderedQty', ''),
        NULLIF(v_item ->> 'quantity', '')
      )::bigint;
      v_cost := (v_item ->> 'unitCostMinor')::bigint;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Invalid purchase order line.' USING ERRCODE = '22023';
    END;

    IF v_product_id IS NULL OR v_qty_big IS NULL OR v_qty_big < 1 OR v_qty_big > 1000000000
       OR v_cost IS NULL OR v_cost < 0 OR v_cost > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Invalid purchase order line.' USING ERRCODE = '22023';
    END IF;
    v_qty := v_qty_big::integer;
    IF v_product_id = ANY(v_seen_products) THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Duplicate product % in purchase order.', v_product_id
        USING ERRCODE = '22023';
    END IF;
    v_seen_products := v_seen_products || v_product_id;

    IF NOT EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.organization_id = v_org AND p.id = v_product_id AND p.is_active = true
    ) THEN
      RAISE EXCEPTION 'NOT_FOUND: Active product not found in this organization.' USING ERRCODE = 'P0002';
    END IF;

    IF (v_cost::numeric * v_qty::numeric) > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
    END IF;
    v_line := v_cost::bigint * v_qty::bigint;
    IF v_total + v_line > 9007199254740991 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Monetary overflow.' USING ERRCODE = '22023';
    END IF;
    v_total := v_total + v_line;

    INSERT INTO public.purchase_order_items (
      organization_id, purchase_order_id, product_id, ordered_qty, unit_cost_minor, line_total_minor
    )
    VALUES (v_org, v_po_id, v_product_id, v_qty, v_cost, v_line);
  END LOOP;

  UPDATE public.purchase_orders SET total_minor = v_total WHERE id = v_po_id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state
  )
  VALUES (
    v_org, p_destination_branch_id, v_uid, v_role, 'purchase_order', v_po_id,
    'purchase_order.created',
    pg_catalog.jsonb_build_object('supplierId', p_supplier_id, 'totalMinor', v_total, 'internalOnly', true)
  );

  RETURN pg_catalog.jsonb_build_object(
    'purchaseOrderId', v_po_id, 'status', 'DRAFT', 'isInternalOnly', true,
    'totalMinor', v_total, 'version', 1
  );
END;
$$;

-- Preserves existing function and grants; only the required-array guard changes.
CREATE OR REPLACE FUNCTION public.fn_record_goods_receipt(
  p_purchase_order_id uuid,
  p_items jsonb,
  p_notes text,
  p_idempotency_key text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','procurement_manager','branch_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_clean_notes text := NULLIF(pg_catalog.btrim(COALESCE(p_notes, '')), '');
  v_idem_key text := pg_catalog.btrim(COALESCE(p_idempotency_key, ''));
  v_po public.purchase_orders%ROWTYPE;
  v_request_hash char(64);
  v_idem_id uuid;
  v_existing_idem public.idempotency_keys%ROWTYPE;
  v_item jsonb;
  v_merged_items jsonb;
  v_po_item public.purchase_order_items%ROWTYPE;
  v_po_item_id uuid;
  v_qty_big bigint;
  v_qty integer;
  v_receipt_id uuid;
  v_receipt_item_id uuid;
  v_all_received boolean := true;
  v_new_status text;
  v_remaining jsonb := '[]'::jsonb;
  v_result jsonb;
  v_prod_id uuid;
BEGIN
  IF p_purchase_order_id IS NULL
     OR pg_catalog.jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_items) = 0
     OR pg_catalog.jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Purchase order and 1-200 receipt items are required.'
      USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_idem_key) < 8 OR pg_catalog.char_length(v_idem_key) > 200 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Idempotency key must be 8-200 characters.' USING ERRCODE = '22023';
  END IF;
  IF v_clean_notes IS NOT NULL AND pg_catalog.char_length(v_clean_notes) > 1000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Notes must be 1000 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(p_items) LOOP
    IF pg_catalog.jsonb_typeof(v_item) <> 'object'
       OR (v_item ->> 'purchaseOrderItemId') IS NULL THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Each receipt line requires purchaseOrderItemId.'
        USING ERRCODE = '22023';
    END IF;
    BEGIN
      v_po_item_id := (v_item ->> 'purchaseOrderItemId')::uuid;
      v_qty_big := COALESCE(
        NULLIF(v_item ->> 'receivedQty', ''),
        NULLIF(v_item ->> 'quantity', '')
      )::bigint;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Invalid receipt line format.' USING ERRCODE = '22023';
    END;
    IF v_qty_big IS NULL OR v_qty_big < 1 OR v_qty_big > 1000000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Each receipt item requires positive whole quantity.'
        USING ERRCODE = '22023';
    END IF;
    v_qty := v_qty_big::integer;
  END LOOP;

  SELECT pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('purchaseOrderItemId', po_item_id::text, 'receivedQty', qty_sum)
    ORDER BY po_item_id ASC
  )
  INTO v_merged_items
  FROM (
    SELECT (item ->> 'purchaseOrderItemId')::uuid AS po_item_id,
           pg_catalog.sum(COALESCE(NULLIF(item ->> 'receivedQty', ''), NULLIF(item ->> 'quantity', ''))::bigint) AS qty_sum
    FROM pg_catalog.jsonb_array_elements(p_items) AS item
    GROUP BY 1
  ) merged;

  SELECT * INTO v_po FROM public.purchase_orders
  WHERE id = p_purchase_order_id AND organization_id = v_org FOR UPDATE;
  IF v_po.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Purchase order not found.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT private.has_branch_access(v_org, v_po.destination_branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: No access to the destination branch.' USING ERRCODE = '42501';
  END IF;

  v_request_hash := private.request_hash(pg_catalog.jsonb_build_object(
    'purchaseOrderId', p_purchase_order_id, 'items', v_merged_items, 'notes', COALESCE(v_clean_notes, '')
  ));

  INSERT INTO public.idempotency_keys (
    organization_id, operation, idempotency_key, actor_id, request_hash, status
  )
  VALUES (v_org, 'goods_receipt', v_idem_key, v_uid, v_request_hash, 'IN_PROGRESS')
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org AND operation = 'goods_receipt'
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

  IF NOT EXISTS (
    SELECT 1 FROM public.branches b
    WHERE b.organization_id = v_org AND b.id = v_po.destination_branch_id AND b.is_active = true
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: Destination branch is inactive.' USING ERRCODE = 'P0001';
  END IF;
  IF v_po.status NOT IN ('APPROVED','PARTIALLY_RECEIVED') THEN
    RAISE EXCEPTION 'INVALID_STATE: Only approved or partially received orders accept goods.'
      USING ERRCODE = 'P0001';
  END IF;

  -- Lock PO items in ascending ID order and validate no over-receipt.
  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_merged_items) LOOP
    IF (v_item ->> 'receivedQty')::bigint > 1000000000 THEN
      RAISE EXCEPTION 'VALIDATION_ERROR: Combined receipt quantity exceeds bounds.' USING ERRCODE = '22023';
    END IF;
    v_qty := (v_item ->> 'receivedQty')::integer;

    SELECT * INTO v_po_item
    FROM public.purchase_order_items poi
    WHERE poi.organization_id = v_org
      AND poi.id = (v_item ->> 'purchaseOrderItemId')::uuid
      AND poi.purchase_order_id = v_po.id
    FOR UPDATE;

    IF v_po_item.id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Purchase order line not found.' USING ERRCODE = 'P0002';
    END IF;
    IF v_qty > v_po_item.ordered_qty - v_po_item.received_qty THEN
      RAISE EXCEPTION 'OVER_RECEIPT: Only % unit(s) remain for line %.',
        v_po_item.ordered_qty - v_po_item.received_qty, v_po_item.id USING ERRCODE = 'P0001';
    END IF;
  END LOOP;

  -- Ensure & lock destination branch_stock rows in ascending product_id order.
  FOR v_prod_id IN
    SELECT DISTINCT poi.product_id
    FROM pg_catalog.jsonb_array_elements(v_merged_items) AS item
    JOIN public.purchase_order_items poi
      ON poi.organization_id = v_org AND poi.id = (item ->> 'purchaseOrderItemId')::uuid
    ORDER BY 1 ASC
  LOOP
    INSERT INTO public.branch_stock (organization_id, branch_id, product_id, available_qty, in_transit_qty)
    VALUES (v_org, v_po.destination_branch_id, v_prod_id, 0, 0)
    ON CONFLICT (organization_id, branch_id, product_id) DO NOTHING;

    PERFORM bs.id
    FROM public.branch_stock bs
    WHERE bs.organization_id = v_org
      AND bs.branch_id = v_po.destination_branch_id
      AND bs.product_id = v_prod_id
    FOR UPDATE;
  END LOOP;

  INSERT INTO public.goods_receipts (
    organization_id, purchase_order_id, destination_branch_id, received_by,
    idempotency_key, notes
  )
  VALUES (
    v_org, v_po.id, v_po.destination_branch_id, v_uid, v_idem_key, v_clean_notes
  )
  RETURNING id INTO v_receipt_id;

  FOR v_item IN SELECT * FROM pg_catalog.jsonb_array_elements(v_merged_items) LOOP
    SELECT * INTO v_po_item
    FROM public.purchase_order_items poi
    WHERE poi.organization_id = v_org
      AND poi.id = (v_item ->> 'purchaseOrderItemId')::uuid
      AND poi.purchase_order_id = v_po.id;
    v_qty := (v_item ->> 'receivedQty')::integer;

    UPDATE public.purchase_order_items
    SET received_qty = received_qty + v_qty
    WHERE id = v_po_item.id;

    INSERT INTO public.goods_receipt_items (
      organization_id, goods_receipt_id, purchase_order_item_id, product_id, received_qty
    )
    VALUES (v_org, v_receipt_id, v_po_item.id, v_po_item.product_id, v_qty)
    RETURNING id INTO v_receipt_item_id;

    UPDATE public.branch_stock
    SET available_qty = available_qty + v_qty, updated_at = pg_catalog.now()
    WHERE organization_id = v_org
      AND branch_id = v_po.destination_branch_id
      AND product_id = v_po_item.product_id;

    INSERT INTO public.stock_ledger (
      organization_id, branch_id, product_id, available_delta, in_transit_delta,
      reason_code, source_type, source_id, actor_id, notes
    )
    VALUES (
      v_org, v_po.destination_branch_id, v_po_item.product_id, v_qty, 0,
      'PO_RECEIPT', 'GOODS_RECEIPT', v_receipt_item_id, v_uid, v_clean_notes
    );
  END LOOP;

  SELECT pg_catalog.bool_and(poi.received_qty = poi.ordered_qty) INTO v_all_received
  FROM public.purchase_order_items poi
  WHERE poi.organization_id = v_org AND poi.purchase_order_id = v_po.id;
  v_new_status := CASE WHEN COALESCE(v_all_received, false) THEN 'RECEIVED' ELSE 'PARTIALLY_RECEIVED' END;

  SELECT COALESCE(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'purchaseOrderItemId', poi.id,
      'productId', poi.product_id,
      'orderedQty', poi.ordered_qty,
      'receivedQty', poi.received_qty,
      'remainingQty', poi.ordered_qty - poi.received_qty
    ) ORDER BY poi.id ASC
  ), '[]'::jsonb)
  INTO v_remaining
  FROM public.purchase_order_items poi
  WHERE poi.organization_id = v_org AND poi.purchase_order_id = v_po.id;

  UPDATE public.purchase_orders
  SET status = v_new_status, version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_po.id;

  v_result := pg_catalog.jsonb_build_object(
    'goodsReceiptId', v_receipt_id,
    'purchaseOrderId', v_po.id,
    'purchaseOrderStatus', v_new_status,
    'version', v_po.version + 1,
    'remainingByItem', v_remaining
  );

  UPDATE public.idempotency_keys
  SET status = 'COMPLETED', response_status = 200, response_body = v_result
  WHERE id = v_idem_id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state, metadata
  )
  VALUES (
    v_org, v_po.destination_branch_id, v_uid, v_role, 'goods_receipt', v_receipt_id,
    'goods_receipt.recorded',
    pg_catalog.jsonb_build_object('purchaseOrderId', v_po.id, 'poStatus', v_new_status),
    pg_catalog.jsonb_build_object('idempotencyKey', v_idem_key)
  );

  RETURN v_result;
END;
$$;

-- Preserves existing function and grants; only the required-array guard changes.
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
  IF pg_catalog.jsonb_typeof(p_payload -> 'lines') IS DISTINCT FROM 'array'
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

-- Preserves existing function and grants; only the required-array guard changes.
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
  IF pg_catalog.jsonb_typeof(v_payload -> 'lines') IS DISTINCT FROM 'array'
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
