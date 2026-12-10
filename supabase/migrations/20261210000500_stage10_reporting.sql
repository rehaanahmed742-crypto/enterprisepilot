-- Stage 10: Deterministic reporting RPCs. No LLM arithmetic. Date buckets use
-- each organization's IANA timezone (DEC-010, BR-RPT-*). Returns are attributed
-- to their own completion date. Revenue is never labeled profit.

CREATE OR REPLACE FUNCTION private.report_caller(p_branch_id uuid)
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
  IF v_role = 'sales_staff' THEN
    RAISE EXCEPTION 'FORBIDDEN: Reporting is not available to this role.' USING ERRCODE = '42501';
  END IF;
  IF p_branch_id IS NOT NULL AND NOT private.has_branch_access(v_org, p_branch_id) THEN
    RAISE EXCEPTION 'FORBIDDEN: No access to the requested branch.' USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'userId', v_uid, 'organizationId', v_org, 'role', v_role
  );
END;
$$;
REVOKE ALL ON FUNCTION private.report_caller(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.report_caller(uuid) TO authenticated, service_role;

-- Gross sales, returns and net sales for a UTC half-open range [from, to).
CREATE OR REPLACE FUNCTION public.fn_sales_summary(
  p_from timestamptz,
  p_to timestamptz,
  p_branch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.report_caller(p_branch_id);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_gross bigint;
  v_returns bigint;
  v_currency_code text;
  v_currency_minor_units integer;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from
     OR (p_to - p_from) > interval '366 days' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid date range (maximum 366 days).'
      USING ERRCODE = '22023';
  END IF;

  SELECT o.currency_code, o.currency_minor_units
  INTO v_currency_code, v_currency_minor_units
  FROM public.organizations o
  WHERE o.id = v_org;

  SELECT COALESCE(pg_catalog.sum(si.line_total_minor), 0)::bigint INTO v_gross
  FROM public.sale_items si
  JOIN public.sales s ON s.organization_id = si.organization_id AND s.id = si.sale_id
  WHERE s.organization_id = v_org
    AND s.status = 'COMPLETED'
    AND s.completed_at >= p_from AND s.completed_at < p_to
    AND (
      (p_branch_id IS NOT NULL AND s.branch_id = p_branch_id)
      OR (p_branch_id IS NULL AND (
        v_role <> 'branch_manager' OR private.has_branch_access(v_org, s.branch_id)
      ))
    );

  SELECT COALESCE(pg_catalog.sum(ri.refund_amount_minor), 0)::bigint INTO v_returns
  FROM public.return_items ri
  JOIN public.returns r ON r.organization_id = ri.organization_id AND r.id = ri.return_id
  WHERE r.organization_id = v_org
    AND r.status = 'COMPLETED'
    AND r.completed_at >= p_from AND r.completed_at < p_to
    AND (
      (p_branch_id IS NOT NULL AND r.branch_id = p_branch_id)
      OR (p_branch_id IS NULL AND (
        v_role <> 'branch_manager' OR private.has_branch_access(v_org, r.branch_id)
      ))
    );

  RETURN pg_catalog.jsonb_build_object(
    'grossSalesMinor', v_gross,
    'returnsMinor', v_returns,
    'netSalesMinor', v_gross - v_returns,
    'currencyCode', v_currency_code,
    'currencyMinorUnits', v_currency_minor_units
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_sales_summary(timestamptz, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sales_summary(timestamptz, timestamptz, uuid) TO authenticated;

-- Per-branch comparison (same deterministic formulas).
CREATE OR REPLACE FUNCTION public.fn_branch_comparison(
  p_from timestamptz,
  p_to timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.report_caller(NULL);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_currency_code text;
  v_currency_minor_units integer;
  v_result jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from
     OR (p_to - p_from) > interval '366 days' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid date range (maximum 366 days).' USING ERRCODE = '22023';
  END IF;
  IF v_role = 'branch_manager' THEN
    RAISE EXCEPTION 'FORBIDDEN: Branch-scoped users cannot compare branches.' USING ERRCODE = '42501';
  END IF;

  SELECT o.currency_code, o.currency_minor_units
  INTO v_currency_code, v_currency_minor_units
  FROM public.organizations o
  WHERE o.id = v_org;

  SELECT COALESCE(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'branchId', sub.branch_id,
      'branchCode', sub.branch_code,
      'branchName', sub.branch_name,
      'grossSalesMinor', sub.gross_sales_minor,
      'returnsMinor', sub.returns_minor,
      'netSalesMinor', sub.gross_sales_minor - sub.returns_minor,
      'currencyCode', v_currency_code,
      'currencyMinorUnits', v_currency_minor_units
    ) ORDER BY sub.branch_code ASC
  ), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT
      b.id::text AS branch_id,
      b.code AS branch_code,
      b.name AS branch_name,
      COALESCE((
        SELECT pg_catalog.sum(si.line_total_minor)
        FROM public.sale_items si
        JOIN public.sales s ON s.organization_id = si.organization_id AND s.id = si.sale_id
        WHERE s.organization_id = v_org AND s.branch_id = b.id
          AND s.status = 'COMPLETED' AND s.completed_at >= p_from AND s.completed_at < p_to
      ), 0)::bigint AS gross_sales_minor,
      COALESCE((
        SELECT pg_catalog.sum(ri.refund_amount_minor)
        FROM public.return_items ri
        JOIN public.returns r ON r.organization_id = ri.organization_id AND r.id = ri.return_id
        WHERE r.organization_id = v_org AND r.branch_id = b.id
          AND r.status = 'COMPLETED' AND r.completed_at >= p_from AND r.completed_at < p_to
      ), 0)::bigint AS returns_minor
    FROM public.branches b
    WHERE b.organization_id = v_org
      AND (
        b.is_active = true
        OR EXISTS (
          SELECT 1 FROM public.sales s
          WHERE s.organization_id = v_org AND s.branch_id = b.id
            AND s.status = 'COMPLETED' AND s.completed_at >= p_from AND s.completed_at < p_to
        )
        OR EXISTS (
          SELECT 1 FROM public.returns r
          WHERE r.organization_id = v_org AND r.branch_id = b.id
            AND r.status = 'COMPLETED' AND r.completed_at >= p_from AND r.completed_at < p_to
        )
      )
  ) AS sub;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_branch_comparison(timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_branch_comparison(timestamptz, timestamptz) TO authenticated;

-- Daily trend bucketed in organization timezone.
CREATE OR REPLACE FUNCTION public.fn_daily_sales_trend(
  p_from timestamptz,
  p_to timestamptz,
  p_branch_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.report_caller(p_branch_id);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_tz text;
  v_result jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from
     OR (p_to - p_from) > interval '366 days' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid date range (maximum 366 days).' USING ERRCODE = '22023';
  END IF;
  SELECT timezone INTO v_tz FROM public.organizations WHERE id = v_org;

  SELECT COALESCE(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'saleDate', sub.sale_date::text,
      'grossSalesMinor', sub.gross_sales_minor,
      'returnsMinor', sub.returns_minor,
      'netSalesMinor', sub.gross_sales_minor - sub.returns_minor
    ) ORDER BY sub.sale_date ASC
  ), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT
      entries.day AS sale_date,
      pg_catalog.sum(entries.gross)::bigint AS gross_sales_minor,
      pg_catalog.sum(entries.ret)::bigint AS returns_minor
    FROM (
      SELECT (s.completed_at AT TIME ZONE v_tz)::date AS day,
             si.line_total_minor AS gross,
             0::bigint AS ret
      FROM public.sales s
      JOIN public.sale_items si ON si.organization_id = s.organization_id AND si.sale_id = s.id
      WHERE s.organization_id = v_org AND s.status = 'COMPLETED'
        AND s.completed_at >= p_from AND s.completed_at < p_to
        AND (
          (p_branch_id IS NOT NULL AND s.branch_id = p_branch_id)
          OR (p_branch_id IS NULL AND (
            v_role <> 'branch_manager' OR private.has_branch_access(v_org, s.branch_id)
          ))
        )
      UNION ALL
      SELECT (r.completed_at AT TIME ZONE v_tz)::date AS day,
             0::bigint AS gross,
             ri.refund_amount_minor AS ret
      FROM public.returns r
      JOIN public.return_items ri ON ri.organization_id = r.organization_id AND ri.return_id = r.id
      WHERE r.organization_id = v_org AND r.status = 'COMPLETED'
        AND r.completed_at >= p_from AND r.completed_at < p_to
        AND (
          (p_branch_id IS NOT NULL AND r.branch_id = p_branch_id)
          OR (p_branch_id IS NULL AND (
            v_role <> 'branch_manager' OR private.has_branch_access(v_org, r.branch_id)
          ))
        )
    ) AS entries
    GROUP BY entries.day
  ) AS sub;

  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_daily_sales_trend(timestamptz, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_daily_sales_trend(timestamptz, timestamptz, uuid) TO authenticated;

-- Best-selling products by quantity and gross sales.
CREATE OR REPLACE FUNCTION public.fn_best_sellers(
  p_from timestamptz,
  p_to timestamptz,
  p_branch_id uuid,
  p_limit integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.report_caller(p_branch_id);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_cap integer := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 50);
  v_result jsonb;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from
     OR (p_to - p_from) > interval '366 days' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid date range (maximum 366 days).' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'productId', sub.product_id,
      'sku', sub.sku,
      'name', sub.name,
      'unitsSold', sub.units_sold,
      'grossSalesMinor', sub.gross_sales_minor
    ) ORDER BY sub.units_sold DESC, sub.sku ASC
  ), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT
      p.id::text AS product_id,
      p.sku,
      p.name,
      pg_catalog.sum(si.quantity)::bigint AS units_sold,
      pg_catalog.sum(si.line_total_minor)::bigint AS gross_sales_minor
    FROM public.sale_items si
    JOIN public.sales s ON s.organization_id = si.organization_id AND s.id = si.sale_id
    JOIN public.products p ON p.organization_id = si.organization_id AND p.id = si.product_id
    WHERE s.organization_id = v_org AND s.status = 'COMPLETED'
      AND s.completed_at >= p_from AND s.completed_at < p_to
      AND (
        (p_branch_id IS NOT NULL AND s.branch_id = p_branch_id)
        OR (p_branch_id IS NULL AND (
          v_role <> 'branch_manager' OR private.has_branch_access(v_org, s.branch_id)
        ))
      )
    GROUP BY p.id, p.sku, p.name
    ORDER BY pg_catalog.sum(si.quantity) DESC, p.sku ASC
    LIMIT v_cap
  ) AS sub;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_best_sellers(timestamptz, timestamptz, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_best_sellers(timestamptz, timestamptz, uuid, integer) TO authenticated;

-- Low-stock summary across authorized branches (includes active SKUs at zero stock).
CREATE OR REPLACE FUNCTION public.fn_low_stock_summary(p_branch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.report_caller(p_branch_id);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_role text := v_ctx ->> 'role';
  v_result jsonb;
BEGIN
  SELECT COALESCE(pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object(
      'branchId', sub.branch_id,
      'branchCode', sub.branch_code,
      'branchName', sub.branch_name,
      'productId', sub.product_id,
      'sku', sub.sku,
      'name', sub.name,
      'availableQty', sub.available_qty,
      'inTransitQty', sub.in_transit_qty,
      'reorderThreshold', sub.reorder_threshold
    ) ORDER BY sub.available_qty ASC, sub.sku ASC, sub.branch_code ASC
  ), '[]'::jsonb)
  INTO v_result
  FROM (
    SELECT
      b.id::text AS branch_id,
      b.code AS branch_code,
      b.name AS branch_name,
      p.id::text AS product_id,
      p.sku,
      p.name,
      COALESCE(bs.available_qty, 0)::integer AS available_qty,
      COALESCE(bs.in_transit_qty, 0)::integer AS in_transit_qty,
      p.reorder_threshold AS reorder_threshold
    FROM public.branches b
    CROSS JOIN public.products p
    LEFT JOIN public.branch_stock bs
      ON bs.organization_id = b.organization_id
      AND bs.branch_id = b.id
      AND bs.product_id = p.id
    WHERE b.organization_id = v_org
      AND b.is_active = true
      AND p.organization_id = v_org
      AND p.is_active = true
      AND COALESCE(bs.available_qty, 0) <= p.reorder_threshold
      AND (
        (p_branch_id IS NOT NULL AND b.id = p_branch_id)
        OR (p_branch_id IS NULL AND (
          v_role <> 'branch_manager' OR private.has_branch_access(v_org, b.id)
        ))
      )
    ORDER BY COALESCE(bs.available_qty, 0) ASC, p.sku ASC, b.code ASC
    LIMIT 200
  ) AS sub;
  RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_low_stock_summary(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_low_stock_summary(uuid) TO authenticated;

-- Pending transfers and purchase orders count/list (operational summary).
CREATE OR REPLACE FUNCTION public.fn_pending_operations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx jsonb := private.report_caller(NULL);
  v_org uuid := (v_ctx ->> 'organizationId')::uuid;
  v_role text := v_ctx ->> 'role';
BEGIN
  IF v_role = 'branch_manager' THEN
    RAISE EXCEPTION 'FORBIDDEN: Org-wide operations summary is unavailable to this role.'
      USING ERRCODE = '42501';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'pendingTransfers', (
      SELECT pg_catalog.count(*)::integer FROM public.transfers
      WHERE organization_id = v_org AND status IN ('REQUESTED','APPROVED','DISPATCHED')
    ),
    'pendingPurchaseOrders', (
      SELECT pg_catalog.count(*)::integer FROM public.purchase_orders
      WHERE organization_id = v_org
        AND status IN ('PENDING_APPROVAL','APPROVED','PARTIALLY_RECEIVED')
    )
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_pending_operations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_pending_operations() TO authenticated;
