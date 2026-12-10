import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./setup";
import type { RecordSaleResult } from "@/app/actions/sales";
import type { Database, UserRole } from "@/types/database";
import {
  resolvePublicSupabaseKey,
  resolveServiceRoleKey,
} from "../../scripts/env-loader.mjs";
import {
  ensureAuthUser,
  ensureBranch,
  ensureMembershipWithBranches,
  ensureOrganization,
} from "../../scripts/supabase-admin-helpers.mjs";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!.trim();
const SUPABASE_PUBLIC_KEY = resolvePublicSupabaseKey()!;
const SUPABASE_SERVICE_ROLE_KEY = resolveServiceRoleKey()!;
const SUPABASE_DB_URL = process.env.SUPABASE_DB_URL!.trim();
const TEST_PASSWORD = process.env.EP_TEST_USER_PASSWORD!.trim();

const TIMEZONE = "America/New_York";

const sql = postgres(SUPABASE_DB_URL, {
  ssl: "require",
  max: 1,
  connect_timeout: 15,
  prepare: false,
});

function createAdminClient(): SupabaseClient<Database> {
  return createClient<Database>(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function createAnonClient(): SupabaseClient<Database> {
  return createClient<Database>(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

async function signInTestUser(email: string): Promise<SupabaseClient<Database>> {
  const client = createAnonClient();
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
  });
  if (error || !data.user || !data.session) {
    throw new Error(`Failed signing in ${email}: ${error?.message}`);
  }
  return client;
}

async function cleanupOrgsAndUsers(
  admin: SupabaseClient<Database>,
  orgIds: string[],
  userIds: string[],
): Promise<void> {
  if (orgIds.length > 0) {
    const immutableTableTriggers = [
      ["audit_logs", "trg_audit_logs_immutable"],
      ["stock_ledger", "trg_stock_ledger_immutable"],
      ["sales", "trg_sales_immutable"],
      ["sale_items", "trg_sale_items_immutable"],
      ["returns", "trg_returns_immutable"],
      ["return_items", "trg_return_items_immutable"],
    ] as const;

    const orderedTables = [
      "audit_logs",
      "return_items",
      "returns",
      "sale_items",
      "sales",
      "transfer_items",
      "transfers",
      "purchase_orders",
      "stock_ledger",
      "branch_stock",
      "products",
      "idempotency_keys",
      "member_branch_assignments",
      "organization_memberships",
      "branches",
    ] as const;

    await sql.begin(async (tx) => {
      for (const [table, trigger] of immutableTableTriggers) {
        await tx.unsafe(`ALTER TABLE public.${table} DISABLE TRIGGER ${trigger}`);
      }
      try {
        for (const table of orderedTables) {
          await tx.unsafe(
            `DELETE FROM public.${table} WHERE organization_id = ANY($1::uuid[])`,
            [orgIds],
          );
        }
        await tx`DELETE FROM public.organizations WHERE id = ANY(${orgIds}::uuid[])`;
      } finally {
        for (const [table, trigger] of immutableTableTriggers) {
          await tx.unsafe(`ALTER TABLE public.${table} ENABLE TRIGGER ${trigger}`);
        }
      }
    });
  }

  for (const userId of userIds) {
    await admin.auth.admin.deleteUser(userId);
  }
}

async function createAndStockProduct(params: {
  client: SupabaseClient<Database>;
  sku: string;
  name: string;
  unitPriceMinor: number;
  reorderThreshold: number;
  stocks: Array<{ branchId: string; qty: number }>;
  idemPrefix: string;
}): Promise<string> {
  const { data: prodData, error: prodErr } = await params.client.rpc(
    "fn_upsert_product",
    {
      p_product_id: null,
      p_sku: params.sku,
      p_name: params.name,
      p_description: null,
      p_category: "ReportingTest",
      p_unit_price_minor: params.unitPriceMinor,
      p_reorder_threshold: params.reorderThreshold,
      p_is_active: true,
      p_expected_version: null,
    },
  );
  if (prodErr || !prodData) {
    throw new Error(`Failed creating product ${params.sku}: ${prodErr?.message}`);
  }
  const productId = (prodData as { productId: string }).productId;

  for (const entry of params.stocks) {
    if (entry.qty === 0) continue;
    const { error: stockErr } = await params.client.rpc("fn_record_stock_movement", {
      p_branch_id: entry.branchId,
      p_product_id: productId,
      p_delta: entry.qty,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `${params.idemPrefix}-load-${randomUUID().slice(0, 8)}`,
      p_notes: `Initial load for ${params.sku}`,
    });
    if (stockErr) {
      throw new Error(`Failed stocking ${params.sku}: ${stockErr.message}`);
    }
  }
  return productId;
}

function collectKeys(value: unknown, into: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, into);
  } else if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      into.push(key);
      collectKeys(nested, into);
    }
  }
  return into;
}

async function expectedSalesTotals(
  orgId: string,
  from: string,
  to: string,
  branchId: string | null,
) {
  const rows = await sql`
    SELECT
      (
        SELECT COALESCE(SUM(si.line_total_minor), 0)
        FROM public.sale_items si
        JOIN public.sales s ON s.organization_id = si.organization_id AND s.id = si.sale_id
        WHERE s.organization_id = ${orgId} AND s.status = 'COMPLETED'
          AND s.completed_at >= ${from}::timestamptz AND s.completed_at < ${to}::timestamptz
          AND (${branchId}::uuid IS NULL OR s.branch_id = ${branchId}::uuid)
      )::text AS gross,
      (
        SELECT COALESCE(SUM(ri.refund_amount_minor), 0)
        FROM public.return_items ri
        JOIN public.returns r ON r.organization_id = ri.organization_id AND r.id = ri.return_id
        WHERE r.organization_id = ${orgId} AND r.status = 'COMPLETED'
          AND r.completed_at >= ${from}::timestamptz AND r.completed_at < ${to}::timestamptz
          AND (${branchId}::uuid IS NULL OR r.branch_id = ${branchId}::uuid)
      )::text AS returns
  `;
  const gross = Number(rows[0]?.gross);
  const returns = Number(rows[0]?.returns);
  return { gross, returns, net: gross - returns };
}

describe("Stage 10 deterministic sales reporting & branch comparison", () => {
  const runTag = randomUUID().slice(0, 8);
  const admin = createAdminClient();
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let orgAId = "";
  let b1Id = "";
  let b2Id = "";
  let b3Id = "";
  let product1Id = "";
  let product2Id = "";
  let windowFrom = "";
  let windowTo = "";

  const emails = {
    orgAdmin: `s10-${runTag}-admin@ep-test.enterprisepilot.test`,
    branchMgr: `s10-${runTag}-mgr@ep-test.enterprisepilot.test`,
    salesStaff: `s10-${runTag}-sales@ep-test.enterprisepilot.test`,
  };

  const userIds: Record<keyof typeof emails, string> = {
    orgAdmin: "",
    branchMgr: "",
    salesStaff: "",
  };

  const clients = {} as Record<keyof typeof emails, SupabaseClient<Database>>;

  beforeAll(async () => {
    const org = await ensureOrganization(admin, {
      name: `Stage10 Org (${runTag})`,
      slug: `s10-org-${runTag}`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: TIMEZONE,
    });
    orgAId = org.organization.id;
    createdOrgIds.push(orgAId);

    b1Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: `B1-${runTag}`,
        name: "Branch B1",
      })
    ).branch.id;
    b2Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: `B2-${runTag}`,
        name: "Branch B2",
      })
    ).branch.id;
    b3Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: `B3-${runTag}`,
        name: "Branch B3",
      })
    ).branch.id;

    const specs: Array<{ key: keyof typeof emails; role: UserRole; branches: string[] }> =
      [
        { key: "orgAdmin", role: "org_admin", branches: [] },
        { key: "branchMgr", role: "branch_manager", branches: [b1Id] },
        { key: "salesStaff", role: "sales_staff", branches: [b1Id] },
      ];

    for (const spec of specs) {
      const { user } = await ensureAuthUser(admin, {
        email: emails[spec.key],
        password: TEST_PASSWORD,
        fullName: `Disposable ${spec.key} ${runTag}`,
        identityKind: "disposable_test",
        fixtureScope: `s10-${runTag}`,
      });
      userIds[spec.key] = user.id;
      createdUserIds.push(user.id);
      await ensureMembershipWithBranches(admin, {
        organizationId: orgAId,
        userId: user.id,
        role: spec.role,
        branchIds: spec.branches,
        isActive: true,
      });
      clients[spec.key] = await signInTestUser(emails[spec.key]);
    }

    // Capture a tight UTC window around fixture creation. All RPC and independent
    // SQL calculations below use these exact bounds.
    windowFrom = new Date(Date.now() - 10 * 60_000).toISOString();

    product1Id = await createAndStockProduct({
      client: clients.orgAdmin,
      sku: `SKU-RPT1-${runTag}`,
      name: "Reporting Probe One",
      unitPriceMinor: 1234,
      reorderThreshold: 2,
      stocks: [
        { branchId: b1Id, qty: 8 },
        { branchId: b2Id, qty: 5 },
        { branchId: b3Id, qty: 0 },
      ],
      idemPrefix: `rpt1-${runTag}`,
    });
    product2Id = await createAndStockProduct({
      client: clients.orgAdmin,
      sku: `SKU-RPT2-${runTag}`,
      name: "Reporting Probe Two",
      unitPriceMinor: 500,
      reorderThreshold: 1,
      stocks: [
        { branchId: b1Id, qty: 4 },
        { branchId: b2Id, qty: 0 },
        { branchId: b3Id, qty: 3 },
      ],
      idemPrefix: `rpt2-${runTag}`,
    });

    const sale1Raw = await clients.orgAdmin.rpc("fn_record_sale", {
      p_branch_id: b1Id,
      p_items: [
        { productId: product1Id, quantity: 2 },
        { productId: product2Id, quantity: 1 },
      ],
      p_idempotency_key: `rpt-sale-1-${runTag}`,
      p_notes: "Stage10 fixture sale B1",
    });
    if (sale1Raw.error || !sale1Raw.data)
      throw new Error(`sale1: ${sale1Raw.error?.message}`);
    const sale1 = sale1Raw.data as unknown as RecordSaleResult;

    const sale2Raw = await clients.orgAdmin.rpc("fn_record_sale", {
      p_branch_id: b2Id,
      p_items: [{ productId: product1Id, quantity: 1 }],
      p_idempotency_key: `rpt-sale-2-${runTag}`,
      p_notes: "Stage10 fixture sale B2",
    });
    if (sale2Raw.error || !sale2Raw.data)
      throw new Error(`sale2: ${sale2Raw.error?.message}`);
    const sale2 = sale2Raw.data as unknown as RecordSaleResult;

    const sale3Raw = await clients.orgAdmin.rpc("fn_record_sale", {
      p_branch_id: b3Id,
      p_items: [{ productId: product2Id, quantity: 2 }],
      p_idempotency_key: `rpt-sale-3-${runTag}`,
      p_notes: "Stage10 fixture sale B3",
    });
    if (sale3Raw.error || !sale3Raw.data)
      throw new Error(`sale3: ${sale3Raw.error?.message}`);

    const sale1Item = sale1.items.find((item) => item.productId === product1Id);
    const sale2Item = sale2.items.find((item) => item.productId === product1Id);
    if (!sale1Item || !sale2Item) throw new Error("Fixture sale item missing");

    const return1Raw = await clients.orgAdmin.rpc("fn_record_return", {
      p_branch_id: b1Id,
      p_original_sale_id: sale1.saleId,
      p_items: [
        { saleItemId: sale1Item.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
      ],
      p_reason: "Stage10 fixture return B1",
      p_idempotency_key: `rpt-ret-1-${runTag}`,
    });
    if (return1Raw.error || !return1Raw.data)
      throw new Error(`return1: ${return1Raw.error?.message}`);

    const return2Raw = await clients.orgAdmin.rpc("fn_record_return", {
      p_branch_id: b2Id,
      p_original_sale_id: sale2.saleId,
      p_items: [
        { saleItemId: sale2Item.saleItemId, quantity: 1, condition: "NON_RESTOCKABLE" },
      ],
      p_reason: "Stage10 fixture return B2",
      p_idempotency_key: `rpt-ret-2-${runTag}`,
    });
    if (return2Raw.error || !return2Raw.data)
      throw new Error(`return2: ${return2Raw.error?.message}`);

    // One REQUESTED transfer makes fn_pending_operations assert a non-zero count.
    const transferRaw = await clients.orgAdmin.rpc("fn_create_transfer", {
      p_source_branch_id: b1Id,
      p_destination_branch_id: b2Id,
      p_items: [{ productId: product1Id, quantity: 1 }],
    });
    if (transferRaw.error || !transferRaw.data) {
      throw new Error(`pending transfer: ${transferRaw.error?.message}`);
    }
    const transferId = (transferRaw.data as { transferId: string }).transferId;
    const submitErr = (
      await clients.orgAdmin.rpc("fn_submit_transfer", { p_transfer_id: transferId })
    ).error;
    if (submitErr) throw new Error(`submit transfer: ${submitErr.message}`);

    windowTo = new Date(Date.now() + 10 * 60_000).toISOString();
  });

  afterAll(async () => {
    try {
      await cleanupOrgsAndUsers(admin, createdOrgIds, createdUserIds);
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  it("matches independent SQL for fn_sales_summary, including branch scoping and non-profit labels", async () => {
    const { data, error } = await clients.orgAdmin.rpc("fn_sales_summary", {
      p_from: windowFrom,
      p_to: windowTo,
      p_branch_id: null,
    });
    expect(error).toBeNull();
    for (const key of collectKeys(data)) {
      expect(key.toLowerCase(), `sales summary key ${key}`).not.toMatch(
        /profit|margin|cogs/,
      );
    }

    const expected = await expectedSalesTotals(orgAId, windowFrom, windowTo, null);
    // Independent fixture calculation: sale1 2968 + sale2 1234 + sale3 1000,
    // returns 1234 (B1) + 1234 (B2).
    expect(expected).toEqual({ gross: 5202, returns: 2468, net: 2734 });
    expect(data).toEqual({
      grossSalesMinor: expected.gross,
      returnsMinor: expected.returns,
      netSalesMinor: expected.net,
      currencyCode: "USD",
      currencyMinorUnits: 2,
    });

    const b1Expected = await expectedSalesTotals(orgAId, windowFrom, windowTo, b1Id);
    expect(b1Expected).toEqual({ gross: 2968, returns: 1234, net: 1734 });
    const b1 = await clients.orgAdmin.rpc("fn_sales_summary", {
      p_from: windowFrom,
      p_to: windowTo,
      p_branch_id: b1Id,
    });
    expect(b1.error).toBeNull();
    expect((b1.data as { netSalesMinor: number }).netSalesMinor).toBe(b1Expected.net);

    // Branch managers see only their assigned branch even when asking org-wide.
    const mgrSummary = await clients.branchMgr.rpc("fn_sales_summary", {
      p_from: windowFrom,
      p_to: windowTo,
      p_branch_id: null,
    });
    expect(mgrSummary.error).toBeNull();
    expect((mgrSummary.data as { netSalesMinor: number }).netSalesMinor).toBe(1734);
  });

  it("matches independent SQL for fn_branch_comparison per branch", async () => {
    const { data, error } = await clients.orgAdmin.rpc("fn_branch_comparison", {
      p_from: windowFrom,
      p_to: windowTo,
    });
    expect(error).toBeNull();

    const rows = await sql`
      SELECT
        b.id::text AS "branchId",
        b.code AS "branchCode",
        b.name AS "branchName",
        (
          SELECT COALESCE(SUM(si.line_total_minor), 0) FROM public.sale_items si
          JOIN public.sales s ON s.organization_id = si.organization_id AND s.id = si.sale_id
          WHERE s.organization_id = ${orgAId} AND s.branch_id = b.id AND s.status = 'COMPLETED'
            AND s.completed_at >= ${windowFrom}::timestamptz AND s.completed_at < ${windowTo}::timestamptz
        )::text AS "grossSalesMinor",
        (
          SELECT COALESCE(SUM(ri.refund_amount_minor), 0) FROM public.return_items ri
          JOIN public.returns r ON r.organization_id = ri.organization_id AND r.id = ri.return_id
          WHERE r.organization_id = ${orgAId} AND r.branch_id = b.id AND r.status = 'COMPLETED'
            AND r.completed_at >= ${windowFrom}::timestamptz AND r.completed_at < ${windowTo}::timestamptz
        )::text AS "returnsMinor"
      FROM public.branches b
      WHERE b.organization_id = ${orgAId}
        AND (
          b.is_active = true
          OR EXISTS (
            SELECT 1 FROM public.sales s WHERE s.organization_id = ${orgAId}
              AND s.branch_id = b.id AND s.status = 'COMPLETED'
              AND s.completed_at >= ${windowFrom}::timestamptz AND s.completed_at < ${windowTo}::timestamptz
          )
          OR EXISTS (
            SELECT 1 FROM public.returns r WHERE r.organization_id = ${orgAId}
              AND r.branch_id = b.id AND r.status = 'COMPLETED'
              AND r.completed_at >= ${windowFrom}::timestamptz AND r.completed_at < ${windowTo}::timestamptz
          )
        )
      ORDER BY b.code ASC
    `;
    const expected = rows.map((row) => ({
      branchId: row.branchId,
      branchCode: row.branchCode,
      branchName: row.branchName,
      grossSalesMinor: Number(row.grossSalesMinor),
      returnsMinor: Number(row.returnsMinor),
      netSalesMinor: Number(row.grossSalesMinor) - Number(row.returnsMinor),
      currencyCode: "USD",
      currencyMinorUnits: 2,
    }));

    expect(expected.map((row) => row.grossSalesMinor)).toEqual([2968, 1234, 1000]);
    expect(expected.map((row) => row.returnsMinor)).toEqual([1234, 1234, 0]);
    expect(data).toEqual(expected);
    for (const key of collectKeys(data)) {
      expect(key.toLowerCase(), `branch comparison key ${key}`).not.toMatch(
        /profit|margin|cogs/,
      );
    }
  });

  it("matches independent SQL for fn_daily_sales_trend in the organization timezone", async () => {
    const { data, error } = await clients.orgAdmin.rpc("fn_daily_sales_trend", {
      p_from: windowFrom,
      p_to: windowTo,
      p_branch_id: null,
    });
    expect(error).toBeNull();

    const rows = await sql`
      SELECT e.day::text AS "saleDate", SUM(e.gross)::text AS gross, SUM(e.ret)::text AS returns
      FROM (
        SELECT (s.completed_at AT TIME ZONE 'America/New_York')::date AS day,
               si.line_total_minor AS gross, 0::bigint AS ret
        FROM public.sales s
        JOIN public.sale_items si ON si.organization_id = s.organization_id AND si.sale_id = s.id
        WHERE s.organization_id = ${orgAId} AND s.status = 'COMPLETED'
          AND s.completed_at >= ${windowFrom}::timestamptz AND s.completed_at < ${windowTo}::timestamptz
        UNION ALL
        SELECT (r.completed_at AT TIME ZONE 'America/New_York')::date AS day,
               0::bigint AS gross, ri.refund_amount_minor AS ret
        FROM public.returns r
        JOIN public.return_items ri ON ri.organization_id = r.organization_id AND ri.return_id = r.id
        WHERE r.organization_id = ${orgAId} AND r.status = 'COMPLETED'
          AND r.completed_at >= ${windowFrom}::timestamptz AND r.completed_at < ${windowTo}::timestamptz
      ) e
      GROUP BY e.day
      ORDER BY e.day ASC
    `;
    const expected = rows.map((row) => {
      const gross = Number(row.gross);
      const returns = Number(row.returns);
      return {
        saleDate: row.saleDate,
        grossSalesMinor: gross,
        returnsMinor: returns,
        netSalesMinor: gross - returns,
      };
    });

    expect(expected.reduce((sum, row) => sum + row.grossSalesMinor, 0)).toBe(5202);
    expect(expected.reduce((sum, row) => sum + row.returnsMinor, 0)).toBe(2468);
    expect(data).toEqual(expected);
  });

  it("matches independent SQL for fn_best_sellers", async () => {
    const { data, error } = await clients.orgAdmin.rpc("fn_best_sellers", {
      p_from: windowFrom,
      p_to: windowTo,
      p_branch_id: null,
      p_limit: 10,
    });
    expect(error).toBeNull();

    const rows = await sql`
      SELECT p.id::text AS "productId", p.sku, p.name,
             SUM(si.quantity)::text AS "unitsSold",
             SUM(si.line_total_minor)::text AS "grossSalesMinor"
      FROM public.sale_items si
      JOIN public.sales s ON s.organization_id = si.organization_id AND s.id = si.sale_id
      JOIN public.products p ON p.organization_id = si.organization_id AND p.id = si.product_id
      WHERE s.organization_id = ${orgAId} AND s.status = 'COMPLETED'
        AND s.completed_at >= ${windowFrom}::timestamptz AND s.completed_at < ${windowTo}::timestamptz
      GROUP BY p.id, p.sku, p.name
      ORDER BY SUM(si.quantity) DESC, p.sku ASC
      LIMIT 10
    `;
    const expected = rows.map((row) => ({
      productId: row.productId,
      sku: row.sku,
      name: row.name,
      unitsSold: Number(row.unitsSold),
      grossSalesMinor: Number(row.grossSalesMinor),
    }));

    expect(expected.length).toBe(2);
    expect(expected.map((row) => row.unitsSold)).toEqual([3, 3]);
    expect(data).toEqual(expected);
  });

  it("matches independent SQL for fn_low_stock_summary", async () => {
    const { data, error } = await clients.orgAdmin.rpc("fn_low_stock_summary", {
      p_branch_id: null,
    });
    expect(error).toBeNull();

    const rows = await sql`
      SELECT b.id::text AS "branchId", b.code AS "branchCode", b.name AS "branchName",
             p.id::text AS "productId", p.sku, p.name,
             COALESCE(bs.available_qty, 0)::int AS "availableQty",
             COALESCE(bs.in_transit_qty, 0)::int AS "inTransitQty",
             p.reorder_threshold AS "reorderThreshold"
      FROM public.branches b
      CROSS JOIN public.products p
      LEFT JOIN public.branch_stock bs ON bs.organization_id = b.organization_id
        AND bs.branch_id = b.id AND bs.product_id = p.id
      WHERE b.organization_id = ${orgAId} AND b.is_active = true
        AND p.organization_id = ${orgAId} AND p.is_active = true
        AND COALESCE(bs.available_qty, 0) <= p.reorder_threshold
      ORDER BY COALESCE(bs.available_qty, 0) ASC, p.sku ASC, b.code ASC
      LIMIT 200
    `;
    const expected = rows.map((row) => ({
      branchId: row.branchId,
      branchCode: row.branchCode,
      branchName: row.branchName,
      productId: row.productId,
      sku: row.sku,
      name: row.name,
      availableQty: row.availableQty,
      inTransitQty: row.inTransitQty,
      reorderThreshold: row.reorderThreshold,
    }));

    expect(expected.length).toBe(3);
    expect(data).toEqual(expected);
  });

  it("matches independent SQL for fn_pending_operations", async () => {
    const { data, error } = await clients.orgAdmin.rpc("fn_pending_operations", {});
    expect(error).toBeNull();

    const rows = await sql`
      SELECT
        (SELECT COUNT(*)::int FROM public.transfers
          WHERE organization_id = ${orgAId} AND status IN ('REQUESTED','APPROVED','DISPATCHED')) AS "pendingTransfers",
        (SELECT COUNT(*)::int FROM public.purchase_orders
          WHERE organization_id = ${orgAId}
            AND status IN ('PENDING_APPROVAL','APPROVED','PARTIALLY_RECEIVED')) AS "pendingPurchaseOrders"
    `;
    expect(rows[0]?.pendingTransfers).toBe(1);
    expect(data).toEqual({
      pendingTransfers: rows[0]?.pendingTransfers,
      pendingPurchaseOrders: rows[0]?.pendingPurchaseOrders,
    });
  });

  it("denies branch_manager org-wide reports and sales_staff all reporting RPCs with 42501", async () => {
    const mgrComparison = await clients.branchMgr.rpc("fn_branch_comparison", {
      p_from: windowFrom,
      p_to: windowTo,
    });
    expect(mgrComparison.error?.code).toBe("42501");

    const mgrPending = await clients.branchMgr.rpc("fn_pending_operations", {});
    expect(mgrPending.error?.code).toBe("42501");

    // Branch manager cannot read another branch's report.
    const mgrOtherBranch = await clients.branchMgr.rpc("fn_sales_summary", {
      p_from: windowFrom,
      p_to: windowTo,
      p_branch_id: b2Id,
    });
    expect(mgrOtherBranch.error?.code).toBe("42501");

    const staffCalls = await Promise.all([
      clients.salesStaff.rpc("fn_sales_summary", {
        p_from: windowFrom,
        p_to: windowTo,
        p_branch_id: b1Id,
      }),
      clients.salesStaff.rpc("fn_branch_comparison", {
        p_from: windowFrom,
        p_to: windowTo,
      }),
      clients.salesStaff.rpc("fn_daily_sales_trend", {
        p_from: windowFrom,
        p_to: windowTo,
        p_branch_id: b1Id,
      }),
      clients.salesStaff.rpc("fn_best_sellers", {
        p_from: windowFrom,
        p_to: windowTo,
        p_branch_id: b1Id,
        p_limit: 10,
      }),
      clients.salesStaff.rpc("fn_low_stock_summary", { p_branch_id: b1Id }),
      clients.salesStaff.rpc("fn_pending_operations", {}),
    ]);
    for (const [index, result] of staffCalls.entries()) {
      expect(result.error?.code, `sales_staff reporting RPC ${index}`).toBe("42501");
    }
  });

  it("rejects invalid reporting ranges server-side", async () => {
    const reversed = await clients.orgAdmin.rpc("fn_sales_summary", {
      p_from: windowTo,
      p_to: windowFrom,
      p_branch_id: null,
    });
    expect(reversed.error?.code).toBe("22023");

    const tooLongFrom = new Date(Date.now() - 400 * 86_400_000).toISOString();
    const tooLong = await clients.orgAdmin.rpc("fn_branch_comparison", {
      p_from: tooLongFrom,
      p_to: windowTo,
    });
    expect(tooLong.error?.code).toBe("22023");
  });
});
