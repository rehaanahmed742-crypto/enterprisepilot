-- Stage 07: Sales, historical price-snapshot line items, returns, and the
-- atomic sale/stock and return/stock RPCs (BR-SALE-01..07, BR-INV-02/03).

CREATE TABLE public.sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  branch_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('DRAFT','COMPLETED','CANCELLED')),
  currency_code char(3) NOT NULL,
  currency_minor_units smallint NOT NULL CHECK (currency_minor_units BETWEEN 0 AND 4),
  total_minor bigint NOT NULL CHECK (total_minor >= 0 AND total_minor <= 9007199254740991),
  created_by uuid NOT NULL REFERENCES public.user_profiles(id),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  completed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, branch_id) REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, branch_id, id),
  UNIQUE (organization_id, idempotency_key)
);
CREATE INDEX idx_sales_org_branch_completed
  ON public.sales (organization_id, branch_id, completed_at DESC) WHERE status = 'COMPLETED';

CREATE TABLE public.sale_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity >= 1),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0 AND unit_price_minor <= 9007199254740991),
  line_total_minor bigint NOT NULL CHECK (
    line_total_minor = quantity::bigint * unit_price_minor
    AND line_total_minor <= 9007199254740991
  ),
  FOREIGN KEY (organization_id, branch_id, sale_id)
    REFERENCES public.sales(organization_id, branch_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES public.products(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, sale_id, product_id)
);

CREATE TABLE public.returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  original_sale_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED')),
  total_refund_minor bigint NOT NULL CHECK (total_refund_minor >= 0 AND total_refund_minor <= 9007199254740991),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
  created_by uuid NOT NULL REFERENCES public.user_profiles(id),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  completed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, branch_id, original_sale_id)
    REFERENCES public.sales(organization_id, branch_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, idempotency_key)
);
CREATE INDEX idx_returns_org_branch_completed
  ON public.returns (organization_id, branch_id, completed_at DESC);

CREATE TABLE public.return_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  return_id uuid NOT NULL,
  sale_item_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity >= 1),
  condition text NOT NULL CHECK (condition IN ('RESTOCKABLE','NON_RESTOCKABLE')),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0 AND unit_price_minor <= 9007199254740991),
  refund_amount_minor bigint NOT NULL CHECK (
    refund_amount_minor = quantity::bigint * unit_price_minor
    AND refund_amount_minor <= 9007199254740991
  ),
  FOREIGN KEY (organization_id, return_id) REFERENCES public.returns(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, sale_item_id) REFERENCES public.sale_items(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id) REFERENCES public.products(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, return_id, sale_item_id, condition),
  UNIQUE (organization_id, id)
);
CREATE INDEX idx_return_items_sale_item ON public.return_items (organization_id, sale_item_id);

-- Immutability of completed sales and returns for application roles.
CREATE TRIGGER trg_sales_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.sales
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();
CREATE TRIGGER trg_returns_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.returns
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();
CREATE TRIGGER trg_sale_items_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.sale_items
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();
CREATE TRIGGER trg_return_items_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.return_items
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

REVOKE ALL ON TABLE public.sales FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.sale_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.returns FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.return_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.sales TO authenticated;
GRANT SELECT ON TABLE public.sale_items TO authenticated;
GRANT SELECT ON TABLE public.returns TO authenticated;
GRANT SELECT ON TABLE public.return_items TO authenticated;

GRANT SELECT, INSERT ON TABLE public.sales TO service_role;
GRANT SELECT, INSERT ON TABLE public.sale_items TO service_role;
GRANT SELECT, INSERT ON TABLE public.returns TO service_role;
GRANT SELECT, INSERT ON TABLE public.return_items TO service_role;

ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales FORCE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.returns FORCE ROW LEVEL SECURITY;
ALTER TABLE public.return_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.return_items FORCE ROW LEVEL SECURITY;

CREATE POLICY sales_select_scoped ON public.sales
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = sales.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR private.has_branch_access(sales.organization_id, sales.branch_id)
        )
    )
  );
CREATE POLICY sale_items_select_scoped ON public.sale_items
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = sale_items.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR private.has_branch_access(sale_items.organization_id, sale_items.branch_id)
        )
    )
  );
CREATE POLICY returns_select_scoped ON public.returns
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = returns.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR private.has_branch_access(returns.organization_id, returns.branch_id)
        )
    )
  );
CREATE POLICY return_items_select_scoped ON public.return_items
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = return_items.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR EXISTS (
            SELECT 1 FROM public.returns r
            WHERE r.organization_id = return_items.organization_id
              AND r.id = return_items.return_id
              AND private.has_branch_access(r.organization_id, r.branch_id)
          )
        )
    )
  );

-- ---------------------------------------------------------------------------
-- RPC: atomic sale with server-computed price snapshots & SKU merging
-- ---------------------------------------------------------------------------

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
  IF p_branch_id IS NULL OR pg_catalog.jsonb_typeof(p_items) <> 'array'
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
REVOKE ALL ON FUNCTION public.fn_record_sale(uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_sale(uuid, jsonb, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- RPC: partial/full returns with eligible-quantity and condition guards
-- ---------------------------------------------------------------------------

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
     OR pg_catalog.jsonb_typeof(p_items) <> 'array'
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
REVOKE ALL ON FUNCTION public.fn_record_return(uuid, uuid, jsonb, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_return(uuid, uuid, jsonb, text, text) TO authenticated;
