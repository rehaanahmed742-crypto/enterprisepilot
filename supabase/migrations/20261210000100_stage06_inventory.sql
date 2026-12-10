-- Stage 06: Product catalog, branch stock projection, append-only stock ledger,
-- and idempotency ownership. All balance changes happen exclusively inside the
-- SECURITY DEFINER RPCs at the end of this file (DEC-013, DEC-014, DEC-015).

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon;
GRANT USAGE ON SCHEMA private TO authenticated, service_role;

-- Generic append-only guard (reused by later stages for immutable tables).
CREATE OR REPLACE FUNCTION private.prevent_immutable_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'FORBIDDEN: % is append-only and cannot be updated or deleted.', TG_TABLE_NAME
    USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION private.prevent_immutable_mutation() FROM PUBLIC, anon, authenticated;

-- Canonical compact JSON serializer (keys sorted lexicographically) so
-- PostgreSQL SHA-256 hashes match Node.js canonical JSON hashes byte-for-byte.
CREATE OR REPLACE FUNCTION private.canonical_json_text(p_val jsonb)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
  v_type text;
  v_parts text[];
  v_key text;
  v_child jsonb;
BEGIN
  IF p_val IS NULL THEN
    RETURN 'null';
  END IF;
  v_type := pg_catalog.jsonb_typeof(p_val);
  IF v_type = 'object' THEN
    SELECT ARRAY(
      SELECT pg_catalog.to_json(k)::text || ':' || private.canonical_json_text(v)
      FROM pg_catalog.jsonb_each(p_val) AS t(k, v)
      ORDER BY k COLLATE "C" ASC
    ) INTO v_parts;
    RETURN '{' || pg_catalog.array_to_string(COALESCE(v_parts, ARRAY[]::text[]), ',') || '}';
  ELSIF v_type = 'array' THEN
    SELECT ARRAY(
      SELECT private.canonical_json_text(elem)
      FROM pg_catalog.jsonb_array_elements(p_val) WITH ORDINALITY AS t(elem, ord)
      ORDER BY ord ASC
    ) INTO v_parts;
    RETURN '[' || pg_catalog.array_to_string(COALESCE(v_parts, ARRAY[]::text[]), ',') || ']';
  ELSE
    RETURN p_val::text;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.canonical_json_text(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.canonical_json_text(jsonb) TO authenticated, service_role;

-- Deterministic SHA-256 request/payload hash.
CREATE OR REPLACE FUNCTION private.request_hash(p_payload jsonb)
RETURNS char(64)
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(private.canonical_json_text(p_payload), 'UTF8')),
    'hex'
  )::char(64);
$$;
REVOKE ALL ON FUNCTION private.request_hash(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.request_hash(jsonb) TO authenticated, service_role;

-- Caller context guard. Returns the verified org/role/branch scope for a writer
-- and verifies an explicit p_branch_id is both authorized and active.
CREATE OR REPLACE FUNCTION private.assert_writer(
  p_branch_id uuid,
  p_allowed_roles text[]
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_branch_active boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.' USING ERRCODE = '28000';
  END IF;

  SELECT om.organization_id, om.role
    INTO v_org, v_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_uid AND om.is_active = true
  LIMIT 1;

  IF v_org IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Active organization membership required.' USING ERRCODE = '42501';
  END IF;

  IF p_allowed_roles IS NULL OR NOT (v_role = ANY(p_allowed_roles)) THEN
    RAISE EXCEPTION 'FORBIDDEN: Role "%" is not permitted for this operation.', v_role
      USING ERRCODE = '42501';
  END IF;

  IF p_branch_id IS NOT NULL THEN
    IF NOT private.has_branch_access(v_org, p_branch_id) THEN
      RAISE EXCEPTION 'FORBIDDEN: No access to the requested branch.' USING ERRCODE = '42501';
    END IF;

    SELECT b.is_active INTO v_branch_active
    FROM public.branches b
    WHERE b.organization_id = v_org AND b.id = p_branch_id;

    IF v_branch_active IS NOT TRUE THEN
      RAISE EXCEPTION 'INVALID_STATE: Inactive branch cannot accept mutations.'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'userId', v_uid, 'organizationId', v_org, 'role', v_role
  );
END;
$$;
REVOKE ALL ON FUNCTION private.assert_writer(uuid, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.assert_writer(uuid, text[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  sku text NOT NULL CHECK (sku ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description text NULL,
  category text NULL,
  unit_price_minor bigint NOT NULL CHECK (
    unit_price_minor >= 0 AND unit_price_minor <= 9007199254740991
  ),
  reorder_threshold integer NOT NULL DEFAULT 0 CHECK (reorder_threshold >= 0),
  is_active boolean NOT NULL DEFAULT true,
  archived_at timestamptz NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL REFERENCES public.user_profiles(id),
  updated_by uuid NOT NULL REFERENCES public.user_profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((is_active = true AND archived_at IS NULL) OR (is_active = false AND archived_at IS NOT NULL)),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, sku)
);
CREATE INDEX idx_products_org_active ON public.products (organization_id, is_active);
CREATE TRIGGER trg_products_updated_at
  BEFORE UPDATE ON public.products FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.branch_stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid NOT NULL,
  available_qty integer NOT NULL DEFAULT 0 CHECK (available_qty >= 0),
  in_transit_qty integer NOT NULL DEFAULT 0 CHECK (in_transit_qty >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES public.products(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, branch_id, product_id)
);
CREATE INDEX idx_branch_stock_lookup
  ON public.branch_stock (organization_id, branch_id, product_id);
CREATE INDEX idx_branch_stock_low
  ON public.branch_stock (organization_id, branch_id, available_qty);
CREATE TRIGGER trg_branch_stock_updated_at
  BEFORE UPDATE ON public.branch_stock FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.stock_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  product_id uuid NOT NULL,
  available_delta integer NOT NULL,
  in_transit_delta integer NOT NULL DEFAULT 0,
  reason_code text NOT NULL CHECK (reason_code IN (
    'INITIAL_LOAD','CYCLE_COUNT','DAMAGE_WRITE_OFF','REVERSAL',
    'SALE','RETURN_RESTOCK','RETURN_DAMAGED',
    'TRANSFER_OUT','IN_TRANSIT','TRANSFER_IN','PO_RECEIPT'
  )),
  source_type text NOT NULL CHECK (source_type IN (
    'MANUAL_ADJUSTMENT','SALE','RETURN','TRANSFER','GOODS_RECEIPT','REVERSAL'
  )),
  source_id uuid NOT NULL,
  reverses_ledger_entry_id uuid NULL REFERENCES public.stock_ledger(id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.user_profiles(id),
  notes text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (available_delta <> 0 OR in_transit_delta <> 0 OR reason_code = 'RETURN_DAMAGED'),
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, product_id)
    REFERENCES public.products(organization_id, id) ON DELETE RESTRICT
);
CREATE INDEX idx_ledger_branch_product_time
  ON public.stock_ledger (organization_id, branch_id, product_id, created_at DESC);
CREATE INDEX idx_ledger_source
  ON public.stock_ledger (organization_id, source_type, source_id);
CREATE TRIGGER trg_stock_ledger_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.stock_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

CREATE TABLE public.idempotency_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  operation text NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  actor_id uuid NOT NULL REFERENCES public.user_profiles(id),
  request_hash char(64) NOT NULL,
  status text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED')),
  response_status integer NULL,
  response_body jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  UNIQUE (organization_id, operation, idempotency_key)
);
CREATE INDEX idx_idem_expires ON public.idempotency_keys (expires_at);

-- ---------------------------------------------------------------------------
-- 2. Privileges and RLS (direct writes are revoked; RPCs own mutations)
-- ---------------------------------------------------------------------------

REVOKE ALL ON TABLE public.products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.branch_stock FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.stock_ledger FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.idempotency_keys FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.products TO authenticated;
GRANT SELECT ON TABLE public.branch_stock TO authenticated;
GRANT SELECT ON TABLE public.stock_ledger TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.products TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.branch_stock TO service_role;
GRANT SELECT, INSERT ON TABLE public.stock_ledger TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.idempotency_keys TO service_role;

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products FORCE ROW LEVEL SECURITY;
ALTER TABLE public.branch_stock ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branch_stock FORCE ROW LEVEL SECURITY;
ALTER TABLE public.stock_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_ledger FORCE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY products_select_own_org ON public.products
  FOR SELECT TO authenticated
  USING (
    organization_id = (SELECT cm.organization_id FROM private.current_membership() cm)
  );

CREATE POLICY branch_stock_select_scoped ON public.branch_stock
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = branch_stock.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR private.has_branch_access(branch_stock.organization_id, branch_stock.branch_id)
        )
    )
  );

CREATE POLICY stock_ledger_select_scoped ON public.stock_ledger
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = stock_ledger.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR private.has_branch_access(stock_ledger.organization_id, stock_ledger.branch_id)
        )
    )
  );

-- ---------------------------------------------------------------------------
-- 3. RPC: product catalog maintenance (optimistic concurrency, archival)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.fn_upsert_product(
  p_product_id uuid,
  p_sku text,
  p_name text,
  p_description text,
  p_category text,
  p_unit_price_minor bigint,
  p_reorder_threshold integer,
  p_is_active boolean,
  p_expected_version integer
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
  v_sku text := pg_catalog.btrim(COALESCE(p_sku, ''));
  v_name text := pg_catalog.btrim(COALESCE(p_name, ''));
  v_desc text := NULLIF(pg_catalog.btrim(COALESCE(p_description, '')), '');
  v_cat text := NULLIF(pg_catalog.btrim(COALESCE(p_category, '')), '');
  v_existing public.products%ROWTYPE;
  v_saved public.products%ROWTYPE;
BEGIN
  IF v_sku !~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid SKU format.' USING ERRCODE = '22023';
  END IF;
  IF pg_catalog.char_length(v_name) < 1 OR pg_catalog.char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Product name must be 1-120 characters.' USING ERRCODE = '22023';
  END IF;
  IF p_unit_price_minor IS NULL OR p_unit_price_minor < 0 OR p_unit_price_minor > 9007199254740991 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid unit price.' USING ERRCODE = '22023';
  END IF;
  IF p_reorder_threshold IS NULL OR p_reorder_threshold < 0 OR p_reorder_threshold > 1000000000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid reorder threshold.' USING ERRCODE = '22023';
  END IF;
  IF p_is_active IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Active flag is required.' USING ERRCODE = '22023';
  END IF;
  IF v_desc IS NOT NULL AND pg_catalog.char_length(v_desc) > 2000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Description is too long.' USING ERRCODE = '22023';
  END IF;
  IF v_cat IS NOT NULL AND pg_catalog.char_length(v_cat) > 80 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Category must be 80 characters or fewer.' USING ERRCODE = '22023';
  END IF;

  IF p_product_id IS NULL THEN
    BEGIN
      INSERT INTO public.products (
        organization_id, sku, name, description, category, unit_price_minor,
        reorder_threshold, is_active, archived_at, version, created_by, updated_by
      )
      VALUES (
        v_org, v_sku, v_name, v_desc, v_cat, p_unit_price_minor,
        p_reorder_threshold, p_is_active, CASE WHEN p_is_active THEN NULL ELSE pg_catalog.now() END,
        1, v_uid, v_uid
      )
      RETURNING * INTO v_saved;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'INVALID_STATE: SKU "%" already exists in this organization.', v_sku
          USING ERRCODE = 'P0001';
    END;
  ELSE
    SELECT * INTO v_existing
    FROM public.products
    WHERE organization_id = v_org AND id = p_product_id
    FOR UPDATE;

    IF v_existing.id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Product not found in this organization.' USING ERRCODE = 'P0002';
    END IF;
    IF p_expected_version IS NULL OR p_expected_version <> v_existing.version THEN
      RAISE EXCEPTION 'STALE_STATE: Product was modified by another user.'
        USING ERRCODE = 'P0001';
    END IF;

    BEGIN
      UPDATE public.products
      SET sku = v_sku,
          name = v_name,
          description = v_desc,
          category = v_cat,
          unit_price_minor = p_unit_price_minor,
          reorder_threshold = p_reorder_threshold,
          is_active = p_is_active,
          archived_at = CASE WHEN p_is_active THEN NULL ELSE COALESCE(v_existing.archived_at, pg_catalog.now()) END,
          version = v_existing.version + 1,
          updated_by = v_uid,
          updated_at = pg_catalog.now()
      WHERE organization_id = v_org AND id = v_existing.id
      RETURNING * INTO v_saved;
    EXCEPTION
      WHEN unique_violation THEN
        RAISE EXCEPTION 'INVALID_STATE: SKU "%" already exists in this organization.', v_sku
          USING ERRCODE = 'P0001';
    END;
  END IF;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state
  )
  VALUES (
    v_org, NULL, v_uid, v_role, 'product', v_saved.id,
    CASE WHEN p_product_id IS NULL THEN 'product.created' ELSE 'product.updated' END,
    CASE WHEN p_product_id IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object(
      'sku', v_existing.sku, 'name', v_existing.name,
      'category', v_existing.category,
      'unit_price_minor', v_existing.unit_price_minor,
      'reorder_threshold', v_existing.reorder_threshold,
      'is_active', v_existing.is_active, 'version', v_existing.version
    ) END,
    pg_catalog.jsonb_build_object(
      'sku', v_saved.sku, 'name', v_saved.name,
      'category', v_saved.category,
      'unit_price_minor', v_saved.unit_price_minor,
      'reorder_threshold', v_saved.reorder_threshold,
      'is_active', v_saved.is_active, 'version', v_saved.version
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'productId', v_saved.id, 'organizationId', v_saved.organization_id,
    'sku', v_saved.sku, 'name', v_saved.name,
    'description', v_saved.description, 'category', v_saved.category,
    'unitPriceMinor', v_saved.unit_price_minor,
    'reorderThreshold', v_saved.reorder_threshold,
    'isActive', v_saved.is_active, 'version', v_saved.version,
    'updatedAt', v_saved.updated_at
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_upsert_product(uuid, text, text, text, text, bigint, integer, boolean, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_upsert_product(uuid, text, text, text, text, bigint, integer, boolean, integer)
  TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. RPC: manual stock receipt / adjustment (ledger + balance in one tx)
-- ---------------------------------------------------------------------------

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
  IF p_idempotency_key IS NULL OR pg_catalog.char_length(pg_catalog.btrim(p_idempotency_key)) < 8
     OR pg_catalog.char_length(p_idempotency_key) > 200 THEN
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
  VALUES (v_org, 'stock_movement', p_idempotency_key, v_uid, v_request_hash, 'IN_PROGRESS')
  ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING
  RETURNING id INTO v_idem_id;

  IF v_idem_id IS NULL THEN
    SELECT * INTO v_existing_idem
    FROM public.idempotency_keys
    WHERE organization_id = v_org
      AND operation = 'stock_movement'
      AND idempotency_key = p_idempotency_key;
    IF v_existing_idem.request_hash <> v_request_hash THEN
      RAISE EXCEPTION 'IDEMPOTENCY_CONFLICT: Key already used for a different request.'
        USING ERRCODE = 'P0001';
    END IF;
    RETURN v_existing_idem.response_body;
  END IF;

  SELECT * INTO v_product
  FROM public.products
  WHERE organization_id = v_org AND id = p_product_id AND is_active = true;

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

  -- Ensure the balance row exists, then lock it deterministically.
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
