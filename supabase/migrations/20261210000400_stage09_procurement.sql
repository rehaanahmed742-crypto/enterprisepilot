-- Stage 09: Internal-only suppliers, supplier products, purchase orders, and goods receipts.
-- No external purchasing, messaging, or payment integration is represented.

CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  lead_time_days integer NOT NULL DEFAULT 1 CHECK (lead_time_days >= 0),
  contact_notes text NULL,
  is_internal_simulated boolean NOT NULL DEFAULT true CHECK (is_internal_simulated = true),
  is_active boolean NOT NULL DEFAULT true,
  archived_at timestamptz NULL,
  created_by uuid NOT NULL REFERENCES public.user_profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((is_active AND archived_at IS NULL) OR (NOT is_active AND archived_at IS NOT NULL)),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, code)
);
CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON public.suppliers FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.supplier_products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  product_id uuid NOT NULL,
  default_unit_cost_minor bigint NOT NULL CHECK (
    default_unit_cost_minor >= 0 AND default_unit_cost_minor <= 9007199254740991
  ),
  is_preferred boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, supplier_id) REFERENCES public.suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id) REFERENCES public.products(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, supplier_id, product_id)
);
CREATE TRIGGER trg_supplier_products_updated_at
  BEFORE UPDATE ON public.supplier_products FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL,
  destination_branch_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN (
    'DRAFT','PENDING_APPROVAL','APPROVED','PARTIALLY_RECEIVED','RECEIVED','REJECTED','CANCELLED'
  )),
  is_internal_only boolean NOT NULL DEFAULT true CHECK (is_internal_only = true),
  currency_code char(3) NOT NULL,
  currency_minor_units smallint NOT NULL CHECK (currency_minor_units BETWEEN 0 AND 4),
  total_minor bigint NOT NULL CHECK (total_minor >= 0 AND total_minor <= 9007199254740991),
  source_proposal_id uuid NULL,
  created_by uuid NOT NULL REFERENCES public.user_profiles(id),
  last_edited_by uuid NULL REFERENCES public.user_profiles(id),
  approved_by uuid NULL REFERENCES public.user_profiles(id),
  approved_at timestamptz NULL,
  rejected_by uuid NULL REFERENCES public.user_profiles(id),
  rejected_at timestamptz NULL,
  rejection_reason text NULL,
  cancelled_by uuid NULL REFERENCES public.user_profiles(id),
  cancelled_at timestamptz NULL,
  cancellation_reason text NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, supplier_id) REFERENCES public.suppliers(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_branch_id) REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  CHECK (approved_by IS NULL OR (
    approved_by <> created_by AND (last_edited_by IS NULL OR approved_by <> last_edited_by)
  )),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, source_proposal_id)
);
CREATE INDEX idx_po_org_status_branch
  ON public.purchase_orders (organization_id, status, destination_branch_id);
CREATE TRIGGER trg_purchase_orders_updated_at
  BEFORE UPDATE ON public.purchase_orders FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  product_id uuid NOT NULL,
  ordered_qty integer NOT NULL CHECK (ordered_qty >= 1 AND ordered_qty <= 1000000000),
  received_qty integer NOT NULL DEFAULT 0 CHECK (received_qty >= 0 AND received_qty <= ordered_qty),
  unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0 AND unit_cost_minor <= 9007199254740991),
  line_total_minor bigint NOT NULL CHECK (
    line_total_minor = ordered_qty::bigint * unit_cost_minor
    AND line_total_minor <= 9007199254740991
  ),
  FOREIGN KEY (organization_id, purchase_order_id) REFERENCES public.purchase_orders(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, product_id) REFERENCES public.products(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, purchase_order_id, product_id)
);

CREATE TABLE public.goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  purchase_order_id uuid NOT NULL,
  destination_branch_id uuid NOT NULL,
  received_by uuid NOT NULL REFERENCES public.user_profiles(id),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  notes text NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, purchase_order_id) REFERENCES public.purchase_orders(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, destination_branch_id) REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, idempotency_key)
);

CREATE TABLE public.goods_receipt_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  goods_receipt_id uuid NOT NULL,
  purchase_order_item_id uuid NOT NULL,
  product_id uuid NOT NULL,
  received_qty integer NOT NULL CHECK (received_qty >= 1),
  FOREIGN KEY (organization_id, goods_receipt_id) REFERENCES public.goods_receipts(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, purchase_order_item_id) REFERENCES public.purchase_order_items(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id) REFERENCES public.products(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id)
);

CREATE TRIGGER trg_goods_receipts_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.goods_receipts
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();
CREATE TRIGGER trg_goods_receipt_items_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.goods_receipt_items
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

REVOKE ALL ON TABLE public.suppliers FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.supplier_products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.purchase_orders FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.purchase_order_items FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.goods_receipts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.goods_receipt_items FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.suppliers TO authenticated;
GRANT SELECT ON TABLE public.supplier_products TO authenticated;
GRANT SELECT ON TABLE public.purchase_orders TO authenticated;
GRANT SELECT ON TABLE public.purchase_order_items TO authenticated;
GRANT SELECT ON TABLE public.goods_receipts TO authenticated;
GRANT SELECT ON TABLE public.goods_receipt_items TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.suppliers TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.supplier_products TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.purchase_orders TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.purchase_order_items TO service_role;
GRANT SELECT, INSERT ON TABLE public.goods_receipts TO service_role;
GRANT SELECT, INSERT ON TABLE public.goods_receipt_items TO service_role;

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers FORCE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_products FORCE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_items FORCE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipt_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipt_items FORCE ROW LEVEL SECURITY;

CREATE POLICY suppliers_select_own_org ON public.suppliers
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = suppliers.organization_id
        AND cm.role <> 'sales_staff'
    )
  );
CREATE POLICY supplier_products_select_own_org ON public.supplier_products
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = supplier_products.organization_id
        AND cm.role <> 'sales_staff'
    )
  );
CREATE POLICY purchase_orders_select_scoped ON public.purchase_orders
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = purchase_orders.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR (
            cm.role = 'branch_manager'
            AND private.has_branch_access(purchase_orders.organization_id, purchase_orders.destination_branch_id)
          )
        )
    )
  );
CREATE POLICY purchase_order_items_select_scoped ON public.purchase_order_items
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.purchase_orders po
      WHERE po.organization_id = purchase_order_items.organization_id
        AND po.id = purchase_order_items.purchase_order_id
    )
  );
CREATE POLICY goods_receipts_select_scoped ON public.goods_receipts
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = goods_receipts.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR (
            cm.role = 'branch_manager'
            AND private.has_branch_access(goods_receipts.organization_id, goods_receipts.destination_branch_id)
          )
        )
    )
  );
CREATE POLICY goods_receipt_items_select_scoped ON public.goods_receipt_items
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.goods_receipts gr
      WHERE gr.organization_id = goods_receipt_items.organization_id
        AND gr.id = goods_receipt_items.goods_receipt_id
    )
  );

-- ---------------------------------------------------------------------------
-- RPC: internal supplier & supplier_product maintenance
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_upsert_supplier(
  p_supplier_id uuid,
  p_code text,
  p_name text,
  p_lead_time_days integer,
  p_contact_notes text,
  p_is_active boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_code text := pg_catalog.btrim(COALESCE(p_code, ''));
  v_name text := pg_catalog.btrim(COALESCE(p_name, ''));
  v_notes text := NULLIF(pg_catalog.btrim(COALESCE(p_contact_notes, '')), '');
  v_existing public.suppliers%ROWTYPE;
  v_saved public.suppliers%ROWTYPE;
BEGIN
  IF v_code !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$' OR pg_catalog.char_length(v_name) < 1
     OR pg_catalog.char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid supplier code or name.' USING ERRCODE = '22023';
  END IF;
  IF p_lead_time_days IS NULL OR p_lead_time_days < 0 OR p_lead_time_days > 3650 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid lead time.' USING ERRCODE = '22023';
  END IF;
  IF p_is_active IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Active flag is required.' USING ERRCODE = '22023';
  END IF;
  IF v_notes IS NOT NULL AND pg_catalog.char_length(v_notes) > 2000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Contact notes must be 2000 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  IF p_supplier_id IS NULL THEN
    BEGIN
      INSERT INTO public.suppliers (
        organization_id, code, name, lead_time_days, contact_notes, is_active, archived_at, created_by
      )
      VALUES (
        v_org, v_code, v_name, p_lead_time_days, v_notes, p_is_active,
        CASE WHEN p_is_active THEN NULL ELSE pg_catalog.now() END, v_uid
      )
      RETURNING * INTO v_saved;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'INVALID_STATE: Supplier code "%" already exists.', v_code USING ERRCODE = 'P0001';
    END;
  ELSE
    SELECT * INTO v_existing FROM public.suppliers
    WHERE organization_id = v_org AND id = p_supplier_id FOR UPDATE;
    IF v_existing.id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Supplier not found in this organization.' USING ERRCODE = 'P0002';
    END IF;
    BEGIN
      UPDATE public.suppliers
      SET code = v_code, name = v_name, lead_time_days = p_lead_time_days,
          contact_notes = v_notes, is_active = p_is_active,
          archived_at = CASE WHEN p_is_active THEN NULL ELSE COALESCE(v_existing.archived_at, pg_catalog.now()) END,
          updated_at = pg_catalog.now()
      WHERE id = v_existing.id
      RETURNING * INTO v_saved;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'INVALID_STATE: Supplier code "%" already exists.', v_code USING ERRCODE = 'P0001';
    END;
  END IF;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state
  )
  VALUES (
    v_org, NULL, v_uid, v_role, 'supplier', v_saved.id,
    CASE WHEN p_supplier_id IS NULL THEN 'supplier.created' ELSE 'supplier.updated' END,
    CASE WHEN p_supplier_id IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object(
      'code', v_existing.code, 'name', v_existing.name,
      'leadTimeDays', v_existing.lead_time_days, 'isActive', v_existing.is_active
    ) END,
    pg_catalog.jsonb_build_object(
      'code', v_saved.code, 'name', v_saved.name,
      'leadTimeDays', v_saved.lead_time_days, 'isActive', v_saved.is_active
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'supplierId', v_saved.id, 'code', v_saved.code, 'name', v_saved.name,
    'leadTimeDays', v_saved.lead_time_days, 'isInternalSimulated', true, 'isActive', v_saved.is_active
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_upsert_supplier(uuid, text, text, integer, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_upsert_supplier(uuid, text, text, integer, text, boolean)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_upsert_supplier_product(
  p_supplier_id uuid,
  p_product_id uuid,
  p_default_unit_cost_minor bigint,
  p_is_preferred boolean,
  p_is_active boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_saved public.supplier_products%ROWTYPE;
BEGIN
  IF p_supplier_id IS NULL OR p_product_id IS NULL OR p_is_preferred IS NULL OR p_is_active IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Supplier, product, preferred, and active flags are required.'
      USING ERRCODE = '22023';
  END IF;
  IF p_default_unit_cost_minor IS NULL OR p_default_unit_cost_minor < 0
     OR p_default_unit_cost_minor > 9007199254740991 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid default unit cost.' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.suppliers s
    WHERE s.organization_id = v_org AND s.id = p_supplier_id
      AND (p_is_active = false OR s.is_active = true)
  ) THEN
    RAISE EXCEPTION 'NOT_FOUND: Active supplier not found in this organization.' USING ERRCODE = 'P0002';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.products p
    WHERE p.organization_id = v_org AND p.id = p_product_id
      AND (p_is_active = false OR p.is_active = true)
  ) THEN
    RAISE EXCEPTION 'NOT_FOUND: Active product not found in this organization.' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public.supplier_products (
    organization_id, supplier_id, product_id, default_unit_cost_minor, is_preferred, is_active
  )
  VALUES (v_org, p_supplier_id, p_product_id, p_default_unit_cost_minor, p_is_preferred, p_is_active)
  ON CONFLICT (organization_id, supplier_id, product_id)
  DO UPDATE SET
    default_unit_cost_minor = EXCLUDED.default_unit_cost_minor,
    is_preferred = EXCLUDED.is_preferred,
    is_active = EXCLUDED.is_active,
    updated_at = pg_catalog.now()
  RETURNING * INTO v_saved;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state
  )
  VALUES (
    v_org, NULL, v_uid, v_role, 'supplier_product', v_saved.id,
    'supplier_product.upserted',
    pg_catalog.jsonb_build_object(
      'supplierId', p_supplier_id, 'productId', p_product_id,
      'defaultUnitCostMinor', v_saved.default_unit_cost_minor,
      'isPreferred', v_saved.is_preferred, 'isActive', v_saved.is_active
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'supplierProductId', v_saved.id,
    'supplierId', v_saved.supplier_id,
    'productId', v_saved.product_id,
    'defaultUnitCostMinor', v_saved.default_unit_cost_minor,
    'isPreferred', v_saved.is_preferred,
    'isActive', v_saved.is_active
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_upsert_supplier_product(uuid, uuid, bigint, boolean, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_upsert_supplier_product(uuid, uuid, bigint, boolean, boolean)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- RPC: internal PO creation (validates active supplier, branch, products)
-- ---------------------------------------------------------------------------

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
     OR pg_catalog.jsonb_typeof(p_items) <> 'array'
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
REVOKE ALL ON FUNCTION public.fn_create_purchase_order(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_create_purchase_order(uuid, uuid, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_submit_purchase_order(p_purchase_order_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_po public.purchase_orders%ROWTYPE;
BEGIN
  SELECT * INTO v_po FROM public.purchase_orders
  WHERE organization_id = v_org AND id = p_purchase_order_id FOR UPDATE;
  IF v_po.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Purchase order not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_po.status <> 'DRAFT' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only DRAFT purchase orders can be submitted.'
      USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.suppliers s
    WHERE s.organization_id = v_org AND s.id = v_po.supplier_id AND s.is_active = true
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: Supplier is inactive.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.branches b
    WHERE b.organization_id = v_org AND b.id = v_po.destination_branch_id AND b.is_active = true
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: Destination branch is inactive.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.purchase_order_items poi
    WHERE poi.organization_id = v_org AND poi.purchase_order_id = v_po.id
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: Purchase order has no items.' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.purchase_order_items poi
    JOIN public.products p ON p.organization_id = poi.organization_id AND p.id = poi.product_id
    WHERE poi.organization_id = v_org AND poi.purchase_order_id = v_po.id AND p.is_active = false
  ) THEN
    RAISE EXCEPTION 'INVALID_STATE: Purchase order contains an archived product.' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.purchase_orders
  SET status = 'PENDING_APPROVAL', last_edited_by = v_uid,
      version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_po.id;
  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state
  )
  VALUES (
    v_org, v_po.destination_branch_id, v_uid, v_role, 'purchase_order', v_po.id,
    'purchase_order.submitted',
    pg_catalog.jsonb_build_object('status', 'DRAFT'),
    pg_catalog.jsonb_build_object('status', 'PENDING_APPROVAL')
  );
  RETURN pg_catalog.jsonb_build_object(
    'purchaseOrderId', v_po.id, 'status', 'PENDING_APPROVAL', 'version', v_po.version + 1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_submit_purchase_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_submit_purchase_order(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_approve_purchase_order(
  p_purchase_order_id uuid,
  p_decision boolean,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_po public.purchase_orders%ROWTYPE;
  v_new_status text;
BEGIN
  IF p_decision IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Decision is required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_po FROM public.purchase_orders
  WHERE organization_id = v_org AND id = p_purchase_order_id FOR UPDATE;
  IF v_po.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Purchase order not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_po.status <> 'PENDING_APPROVAL' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only PENDING_APPROVAL orders can be decided.'
      USING ERRCODE = 'P0001';
  END IF;
  IF v_uid = v_po.created_by OR v_uid = v_po.last_edited_by THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: A creator or editor cannot approve this order.'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_decision = false AND (p_reason IS NULL OR pg_catalog.btrim(p_reason) = '') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A rejection reason is required.' USING ERRCODE = '22023';
  END IF;

  v_new_status := CASE WHEN p_decision THEN 'APPROVED' ELSE 'REJECTED' END;
  UPDATE public.purchase_orders
  SET status = v_new_status,
      approved_by = CASE WHEN p_decision THEN v_uid ELSE NULL END,
      approved_at = CASE WHEN p_decision THEN pg_catalog.now() ELSE NULL END,
      rejected_by = CASE WHEN p_decision THEN NULL ELSE v_uid END,
      rejected_at = CASE WHEN p_decision THEN NULL ELSE pg_catalog.now() END,
      rejection_reason = CASE WHEN p_decision THEN NULL ELSE pg_catalog.btrim(p_reason) END,
      version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_po.id;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_po.destination_branch_id, v_uid, v_role, 'purchase_order', v_po.id,
    CASE WHEN p_decision THEN 'purchase_order.approved' ELSE 'purchase_order.rejected' END,
    pg_catalog.jsonb_build_object('status', 'PENDING_APPROVAL'),
    pg_catalog.jsonb_build_object('status', v_new_status),
    pg_catalog.jsonb_build_object('reason', p_reason)
  );
  RETURN pg_catalog.jsonb_build_object(
    'purchaseOrderId', v_po.id, 'status', v_new_status, 'version', v_po.version + 1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_approve_purchase_order(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_approve_purchase_order(uuid, boolean, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_cancel_purchase_order(p_purchase_order_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.assert_writer(NULL, ARRAY['org_admin','procurement_manager']);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_uid uuid := (v_ctx ->> 'userId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_po public.purchase_orders%ROWTYPE;
  v_received integer;
BEGIN
  IF p_reason IS NULL OR pg_catalog.btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Cancellation reason is required.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_po FROM public.purchase_orders
  WHERE organization_id = v_org AND id = p_purchase_order_id FOR UPDATE;
  IF v_po.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Purchase order not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_po.status NOT IN ('DRAFT','PENDING_APPROVAL','APPROVED') THEN
    RAISE EXCEPTION 'INVALID_STATE: This purchase order cannot be cancelled.'
      USING ERRCODE = 'P0001';
  END IF;
  SELECT COALESCE(pg_catalog.sum(received_qty), 0)::integer INTO v_received
  FROM public.purchase_order_items
  WHERE organization_id = v_org AND purchase_order_id = v_po.id;
  IF v_received > 0 THEN
    RAISE EXCEPTION 'INVALID_STATE: Orders with received goods cannot be cancelled.'
      USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.purchase_orders
  SET status = 'CANCELLED', cancelled_by = v_uid, cancelled_at = pg_catalog.now(),
      cancellation_reason = pg_catalog.btrim(p_reason),
      version = version + 1, updated_at = pg_catalog.now()
  WHERE id = v_po.id;
  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_po.destination_branch_id, v_uid, v_role, 'purchase_order', v_po.id,
    'purchase_order.cancelled',
    pg_catalog.jsonb_build_object('status', v_po.status),
    pg_catalog.jsonb_build_object('status', 'CANCELLED'),
    pg_catalog.jsonb_build_object('reason', pg_catalog.btrim(p_reason))
  );
  RETURN pg_catalog.jsonb_build_object(
    'purchaseOrderId', v_po.id, 'status', 'CANCELLED', 'version', v_po.version + 1
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_cancel_purchase_order(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cancel_purchase_order(uuid, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- RPC: partial/full goods receipt with strict no-over-receipt & branch_stock init
-- ---------------------------------------------------------------------------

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
     OR pg_catalog.jsonb_typeof(p_items) <> 'array'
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
REVOKE ALL ON FUNCTION public.fn_record_goods_receipt(uuid, jsonb, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_goods_receipt(uuid, jsonb, text, text) TO authenticated;
