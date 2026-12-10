import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./setup";
import type { ProcurementLifecycleResult } from "@/app/actions/procurement";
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
  const sql = postgres(SUPABASE_DB_URL, {
    ssl: "require",
    max: 1,
    connect_timeout: 15,
    prepare: false,
  });

  try {
    if (orgIds.length > 0) {
      const immutableTableTriggers = [
        ["audit_logs", "trg_audit_logs_immutable"],
        ["stock_ledger", "trg_stock_ledger_immutable"],
        ["sales", "trg_sales_immutable"],
        ["sale_items", "trg_sale_items_immutable"],
        ["returns", "trg_returns_immutable"],
        ["return_items", "trg_return_items_immutable"],
        ["goods_receipts", "trg_goods_receipts_immutable"],
        ["goods_receipt_items", "trg_goods_receipt_items_immutable"],
      ] as const;

      // Child-to-parent: receipt items before receipts/PO items, POs before
      // suppliers, everything before products/branches.
      const orderedTables = [
        "audit_logs",
        "goods_receipt_items",
        "goods_receipts",
        "return_items",
        "returns",
        "sale_items",
        "sales",
        "transfer_items",
        "transfers",
        "purchase_order_items",
        "purchase_orders",
        "stock_ledger",
        "branch_stock",
        "supplier_products",
        "suppliers",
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
  } finally {
    try {
      await sql.end({ timeout: 5 });
    } finally {
      for (const userId of userIds) {
        await admin.auth.admin.deleteUser(userId);
      }
    }
  }
}

interface SupplierRecord {
  supplierId: string;
  code: string;
  name: string;
  leadTimeDays: number;
  isInternalSimulated: boolean;
  isActive: boolean;
}

async function createActiveProduct(
  client: SupabaseClient<Database>,
  sku: string,
  name: string,
): Promise<string> {
  const { data, error } = await client.rpc("fn_upsert_product", {
    p_product_id: null,
    p_sku: sku,
    p_name: name,
    p_description: null,
    p_category: "ProcurementTest",
    p_unit_price_minor: 2450,
    p_reorder_threshold: 2,
    p_is_active: true,
    p_expected_version: null,
  });
  if (error || !data) {
    throw new Error(`Failed creating product ${sku}: ${error?.message}`);
  }
  return (data as { productId: string }).productId;
}

async function createActiveSupplier(
  client: SupabaseClient<Database>,
  code: string,
  name: string,
  leadTimeDays = 3,
): Promise<SupplierRecord> {
  const { data, error } = await client.rpc("fn_upsert_supplier", {
    p_supplier_id: null,
    p_code: code,
    p_name: name,
    p_lead_time_days: leadTimeDays,
    p_contact_notes: `Integration contact ${code}`,
    p_is_active: true,
  });
  if (error || !data) {
    throw new Error(`Failed creating supplier ${code}: ${error?.message}`);
  }
  return data as unknown as SupplierRecord;
}

async function mapSupplierCost(
  client: SupabaseClient<Database>,
  supplierId: string,
  productId: string,
  unitCostMinor: number,
): Promise<{ supplierProductId: string; defaultUnitCostMinor: number }> {
  const { data, error } = await client.rpc("fn_upsert_supplier_product", {
    p_supplier_id: supplierId,
    p_product_id: productId,
    p_default_unit_cost_minor: unitCostMinor,
    p_is_preferred: true,
    p_is_active: true,
  });
  if (error || !data) {
    throw new Error(`Failed mapping supplier SKU cost: ${error?.message}`);
  }
  return data as unknown as {
    supplierProductId: string;
    defaultUnitCostMinor: number;
  };
}

describe("Stage 09 procurement, four-eyes, goods receipt immutability, idempotency, and RLS", () => {
  const runTag = randomUUID().slice(0, 8);
  const admin = createAdminClient();
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let orgId = "";
  let destBranchId = "";
  let otherBranchId = "";

  const emails = {
    creator: `s09-${runTag}-creator@ep-test.enterprisepilot.test`,
    approver: `s09-${runTag}-approver@ep-test.enterprisepilot.test`,
    proc: `s09-${runTag}-proc@ep-test.enterprisepilot.test`,
    mgrDest: `s09-${runTag}-mgr-dest@ep-test.enterprisepilot.test`,
    mgrOther: `s09-${runTag}-mgr-other@ep-test.enterprisepilot.test`,
    sales: `s09-${runTag}-sales@ep-test.enterprisepilot.test`,
    analyst: `s09-${runTag}-analyst@ep-test.enterprisepilot.test`,
  };

  type UserKey = keyof typeof emails;

  const userIds: Record<UserKey, string> = {
    creator: "",
    approver: "",
    proc: "",
    mgrDest: "",
    mgrOther: "",
    sales: "",
    analyst: "",
  };

  const clients = {} as Record<UserKey, SupabaseClient<Database>>;

  beforeAll(async () => {
    const org = await ensureOrganization(admin, {
      name: `Stage09 Org (${runTag})`,
      slug: `s09-org-${runTag}`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    });
    orgId = org.organization.id;
    createdOrgIds.push(orgId);

    destBranchId = (
      await ensureBranch(admin, {
        organizationId: orgId,
        code: `S09D-${runTag}`,
        name: "Destination Branch",
      })
    ).branch.id;
    otherBranchId = (
      await ensureBranch(admin, {
        organizationId: orgId,
        code: `S09O-${runTag}`,
        name: "Other Branch",
      })
    ).branch.id;

    const specs: Array<{
      key: UserKey;
      role: UserRole;
      branches: string[];
    }> = [
      { key: "creator", role: "org_admin", branches: [] },
      { key: "approver", role: "org_admin", branches: [] },
      { key: "proc", role: "procurement_manager", branches: [] },
      { key: "mgrDest", role: "branch_manager", branches: [destBranchId] },
      { key: "mgrOther", role: "branch_manager", branches: [otherBranchId] },
      { key: "sales", role: "sales_staff", branches: [destBranchId] },
      { key: "analyst", role: "read_only_analyst", branches: [] },
    ];

    for (const spec of specs) {
      const { user } = await ensureAuthUser(admin, {
        email: emails[spec.key],
        password: TEST_PASSWORD,
        fullName: `Disposable ${spec.key} ${runTag}`,
        identityKind: "disposable_test",
        fixtureScope: `s09-${runTag}`,
      });
      userIds[spec.key] = user.id;
      createdUserIds.push(user.id);
      await ensureMembershipWithBranches(admin, {
        organizationId: orgId,
        userId: user.id,
        role: spec.role,
        branchIds: spec.branches,
        isActive: true,
      });
      clients[spec.key] = await signInTestUser(emails[spec.key]);
    }
  });

  afterAll(async () => {
    await cleanupOrgsAndUsers(admin, createdOrgIds, createdUserIds);
  });

  it("rejects SQL NULL purchase-order and goods-receipt items at the RPC boundary", async () => {
    const order = await clients.creator.rpc("fn_create_purchase_order", {
      p_supplier_id: randomUUID(),
      p_destination_branch_id: destBranchId,
      p_items: null,
    });
    expect(order.error?.code).toBe("22023");
    expect(order.data).toBeNull();

    const receipt = await clients.creator.rpc("fn_record_goods_receipt", {
      p_purchase_order_id: randomUUID(),
      p_items: null,
      p_notes: "Null-input regression",
      p_idempotency_key: `null-receipt-${runTag}`,
    });
    expect(receipt.error?.code).toBe("22023");
    expect(receipt.data).toBeNull();
  });

  it("upserts suppliers and supplier SKU costs through the real RPCs with role gates and sales_staff RLS", async () => {
    const { proc, sales, analyst, mgrDest } = clients;

    const productId = await createActiveProduct(
      proc,
      `SKU-S09MAP-${runTag}`,
      "Stage09 Mapped SKU",
    );

    const code = `SUPS09-${runTag}`;
    const supplier = await createActiveSupplier(
      proc,
      code,
      `Stage09 Supplier ${runTag}`,
      3,
    );
    expect(supplier.code).toBe(code);
    expect(supplier.isInternalSimulated).toBe(true);
    expect(supplier.isActive).toBe(true);

    // Re-upsert with an ID updates the same supplier rather than creating a new one.
    const { data: updatedRaw, error: updatedErr } = await proc.rpc("fn_upsert_supplier", {
      p_supplier_id: supplier.supplierId,
      p_code: code,
      p_name: `Stage09 Supplier Renamed ${runTag}`,
      p_lead_time_days: 7,
      p_contact_notes: `Updated contact ${runTag}`,
      p_is_active: true,
    });
    expect(updatedErr).toBeNull();
    const updated = updatedRaw as unknown as SupplierRecord;
    expect(updated.supplierId).toBe(supplier.supplierId);
    expect(updated.leadTimeDays).toBe(7);

    const mapping = await mapSupplierCost(proc, supplier.supplierId, productId, 2100);
    expect(mapping.defaultUnitCostMinor).toBe(2100);

    const { data: storedMapping } = await admin
      .from("supplier_products")
      .select("supplier_id, product_id, default_unit_cost_minor, is_preferred")
      .eq("id", mapping.supplierProductId)
      .single();
    expect(storedMapping).toMatchObject({
      supplier_id: supplier.supplierId,
      product_id: productId,
      default_unit_cost_minor: 2100,
      is_preferred: true,
    });

    // Re-upsert the same supplier/SKU pair updates the cost in place.
    const { data: remappedRaw, error: remappedErr } = await proc.rpc(
      "fn_upsert_supplier_product",
      {
        p_supplier_id: supplier.supplierId,
        p_product_id: productId,
        p_default_unit_cost_minor: 2750,
        p_is_preferred: false,
        p_is_active: true,
      },
    );
    expect(remappedErr).toBeNull();
    const remapped = remappedRaw as { supplierProductId: string };
    expect(remapped.supplierProductId).toBe(mapping.supplierProductId);

    // Role gates: only org_admin / procurement_manager can maintain the directory.
    for (const [label, client] of [
      ["sales_staff", sales],
      ["read_only_analyst", analyst],
      ["branch_manager", mgrDest],
    ] as const) {
      const { error: supplierErr } = await client.rpc("fn_upsert_supplier", {
        p_supplier_id: null,
        p_code: `DENIED-${runTag}-${label}`,
        p_name: "Denied",
        p_lead_time_days: 1,
        p_contact_notes: null,
        p_is_active: true,
      });
      expect(supplierErr?.code, `${label} fn_upsert_supplier`).toBe("42501");

      const { error: mappingErr } = await client.rpc("fn_upsert_supplier_product", {
        p_supplier_id: supplier.supplierId,
        p_product_id: productId,
        p_default_unit_cost_minor: 100,
        p_is_preferred: false,
        p_is_active: true,
      });
      expect(mappingErr?.code, `${label} fn_upsert_supplier_product`).toBe("42501");
    }

    // RLS: sales_staff cannot read the supplier directory or SKU cost mappings.
    const { data: salesSuppliers } = await sales
      .from("suppliers")
      .select("id")
      .eq("organization_id", orgId);
    expect(salesSuppliers).toEqual([]);

    const { data: salesMappings } = await sales
      .from("supplier_products")
      .select("id")
      .eq("organization_id", orgId);
    expect(salesMappings).toEqual([]);
  });

  it("executes create -> submit -> different approver -> partial/final receipt, enforces four-eyes, immutability, idempotency, and RLS", async () => {
    const { creator, approver, proc, mgrDest, mgrOther, sales, analyst } = clients;

    const productId = await createActiveProduct(
      proc,
      `SKU-S09LIFE-${runTag}`,
      "Stage09 Lifecycle SKU",
    );
    const supplier = await createActiveSupplier(
      proc,
      `SUPLIFE-${runTag}`,
      `Stage09 Lifecycle Supplier ${runTag}`,
    );
    await mapSupplierCost(proc, supplier.supplierId, productId, 2100);

    // 1. Creator makes a DRAFT with two lines (4 units each).
    const { data: draftRaw, error: draftErr } = await creator.rpc(
      "fn_create_purchase_order",
      {
        p_supplier_id: supplier.supplierId,
        p_destination_branch_id: destBranchId,
        p_items: [{ productId, quantity: 4, unitCostMinor: 2100 }],
      },
    );
    expect(draftErr).toBeNull();
    const draft = draftRaw as unknown as ProcurementLifecycleResult;
    expect(draft.status).toBe("DRAFT");
    expect(draft.version).toBe(1);
    expect(draft.isInternalOnly).toBe(true);
    expect(draft.totalMinor).toBe(8400);

    const { data: poItems } = await admin
      .from("purchase_order_items")
      .select(
        "id, product_id, ordered_qty, received_qty, unit_cost_minor, line_total_minor",
      )
      .eq("purchase_order_id", draft.purchaseOrderId);
    expect(poItems?.length).toBe(1);
    const itemId = poItems![0]!.id;
    expect(poItems![0]).toMatchObject({
      product_id: productId,
      ordered_qty: 4,
      received_qty: 0,
      unit_cost_minor: 2100,
      line_total_minor: 8400,
    });

    // 2. Creator submits -> PENDING_APPROVAL, then self-approval is blocked.
    const { data: pendingRaw, error: pendingErr } = await creator.rpc(
      "fn_submit_purchase_order",
      { p_purchase_order_id: draft.purchaseOrderId },
    );
    expect(pendingErr).toBeNull();
    expect((pendingRaw as unknown as ProcurementLifecycleResult).status).toBe(
      "PENDING_APPROVAL",
    );

    const { error: selfApproveErr } = await creator.rpc("fn_approve_purchase_order", {
      p_purchase_order_id: draft.purchaseOrderId,
      p_decision: true,
      p_reason: "",
    });
    expect(selfApproveErr?.code).toBe("P0001");
    expect(selfApproveErr?.message).toContain("SELF_APPROVAL_FORBIDDEN");

    // A different approver succeeds (four-eyes).
    const { data: approvedRaw, error: approveErr } = await approver.rpc(
      "fn_approve_purchase_order",
      {
        p_purchase_order_id: draft.purchaseOrderId,
        p_decision: true,
        p_reason: "",
      },
    );
    expect(approveErr).toBeNull();
    expect((approvedRaw as unknown as ProcurementLifecycleResult).status).toBe(
      "APPROVED",
    );

    const { data: approvedPo } = await admin
      .from("purchase_orders")
      .select("approved_by, status")
      .eq("id", draft.purchaseOrderId)
      .single();
    expect(approvedPo?.approved_by).toBe(userIds.approver);
    expect(approvedPo?.status).toBe("APPROVED");

    // 3. Branch manager of another branch and sales_staff cannot receive.
    for (const [label, client, expected] of [
      ["other branch manager", mgrOther, "42501"],
      ["sales_staff", sales, "42501"],
      ["read_only_analyst", analyst, "42501"],
    ] as const) {
      const { error } = await client.rpc("fn_record_goods_receipt", {
        p_purchase_order_id: draft.purchaseOrderId,
        p_items: [{ purchaseOrderItemId: itemId, receivedQty: 1 }],
        p_notes: `Denied ${label}`,
        p_idempotency_key: `s09-denied-${runTag}-${label.replace(/\s/g, "-")}`,
      });
      expect(error?.code, `${label} receipt`).toBe(expected);
    }

    // 4. Partial receipt by the destination branch manager.
    const partialKey = `s09-partial-${runTag}`;
    const partialItems = [{ purchaseOrderItemId: itemId, receivedQty: 1 }];
    const { data: partialRaw, error: partialErr } = await mgrDest.rpc(
      "fn_record_goods_receipt",
      {
        p_purchase_order_id: draft.purchaseOrderId,
        p_items: partialItems,
        p_notes: `Partial receipt ${runTag}`,
        p_idempotency_key: partialKey,
      },
    );
    expect(partialErr).toBeNull();
    const partial = partialRaw as unknown as ProcurementLifecycleResult;
    expect(partial.purchaseOrderStatus).toBe("PARTIALLY_RECEIVED");
    expect(partial.goodsReceiptId).toBeTruthy();
    expect(partial.remainingByItem?.[0]).toMatchObject({
      purchaseOrderItemId: itemId,
      orderedQty: 4,
      receivedQty: 1,
      remainingQty: 3,
    });

    const { data: stockAfterPartial } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("organization_id", orgId)
      .eq("branch_id", destBranchId)
      .eq("product_id", productId)
      .single();
    expect(stockAfterPartial).toEqual({ available_qty: 1, in_transit_qty: 0 });

    // Idempotent replay of the same key/payload returns the cached result.
    const { data: replayRaw, error: replayErr } = await mgrDest.rpc(
      "fn_record_goods_receipt",
      {
        p_purchase_order_id: draft.purchaseOrderId,
        p_items: partialItems,
        p_notes: `Partial receipt ${runTag}`,
        p_idempotency_key: partialKey,
      },
    );
    expect(replayErr).toBeNull();
    expect(replayRaw).toEqual(partialRaw);

    // Reusing the key with a different payload is an idempotency conflict.
    const { error: conflictErr } = await mgrDest.rpc("fn_record_goods_receipt", {
      p_purchase_order_id: draft.purchaseOrderId,
      p_items: [{ purchaseOrderItemId: itemId, receivedQty: 2 }],
      p_notes: `Partial receipt ${runTag}`,
      p_idempotency_key: partialKey,
    });
    expect(conflictErr?.code).toBe("P0001");
    expect(conflictErr?.message).toContain("IDEMPOTENCY_CONFLICT");

    // Over-receipt beyond the remaining 3 units is rejected.
    const { error: overReceiptErr } = await mgrDest.rpc("fn_record_goods_receipt", {
      p_purchase_order_id: draft.purchaseOrderId,
      p_items: [{ purchaseOrderItemId: itemId, receivedQty: 4 }],
      p_notes: `Over receipt ${runTag}`,
      p_idempotency_key: `s09-over-${runTag}`,
    });
    expect(overReceiptErr?.code).toBe("P0001");
    expect(overReceiptErr?.message).toContain("OVER_RECEIPT");

    // 5. Final receipt of the remaining 3 units -> RECEIVED.
    const finalKey = `s09-final-${runTag}`;
    const { data: finalRaw, error: finalErr } = await proc.rpc(
      "fn_record_goods_receipt",
      {
        p_purchase_order_id: draft.purchaseOrderId,
        p_items: [{ purchaseOrderItemId: itemId, receivedQty: 3 }],
        p_notes: `Final receipt ${runTag}`,
        p_idempotency_key: finalKey,
      },
    );
    expect(finalErr).toBeNull();
    const finalReceipt = finalRaw as unknown as ProcurementLifecycleResult;
    expect(finalReceipt.purchaseOrderStatus).toBe("RECEIVED");
    expect(finalReceipt.remainingByItem?.[0]?.remainingQty).toBe(0);

    const { data: stockAfterFinal } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("organization_id", orgId)
      .eq("branch_id", destBranchId)
      .eq("product_id", productId)
      .single();
    expect(stockAfterFinal).toEqual({ available_qty: 4, in_transit_qty: 0 });

    const { data: receiptLedger } = await admin
      .from("stock_ledger")
      .select("available_delta, reason_code, source_type")
      .eq("organization_id", orgId)
      .eq("reason_code", "PO_RECEIPT")
      .eq("source_type", "GOODS_RECEIPT");
    expect(receiptLedger?.length).toBe(2);
    expect(receiptLedger?.reduce((sum, row) => sum + row.available_delta, 0)).toBe(4);

    const { data: goodsReceipts } = await admin
      .from("goods_receipts")
      .select("id")
      .eq("purchase_order_id", draft.purchaseOrderId);
    expect(goodsReceipts?.length).toBe(2);

    const { data: goodsReceiptItems } = await admin
      .from("goods_receipt_items")
      .select("id, received_qty")
      .eq("organization_id", orgId);
    expect(goodsReceiptItems?.length).toBe(2);
    expect(goodsReceiptItems?.reduce((sum, row) => sum + row.received_qty, 0)).toBe(4);

    // 6. A RECEIVED order accepts no more goods.
    const { error: postReceivedErr } = await proc.rpc("fn_record_goods_receipt", {
      p_purchase_order_id: draft.purchaseOrderId,
      p_items: [{ purchaseOrderItemId: itemId, receivedQty: 1 }],
      p_notes: `Too late ${runTag}`,
      p_idempotency_key: `s09-late-${runTag}`,
    });
    expect(postReceivedErr?.code).toBe("P0001");
    expect(postReceivedErr?.message).toContain("INVALID_STATE");

    // 7. Goods receipts and their lines are append-only even for the DB owner.
    const sql = postgres(SUPABASE_DB_URL, {
      ssl: "require",
      max: 1,
      connect_timeout: 15,
      prepare: false,
    });
    try {
      await expect(
        sql`UPDATE public.goods_receipts SET notes = 'tampered' WHERE id = ${partial.goodsReceiptId!}`,
      ).rejects.toThrow(/append-only/i);
      await expect(
        sql`DELETE FROM public.goods_receipts WHERE id = ${partial.goodsReceiptId!}`,
      ).rejects.toThrow(/append-only/i);
      await expect(
        sql`UPDATE public.goods_receipt_items SET received_qty = 999 WHERE goods_receipt_id = ${partial.goodsReceiptId!}`,
      ).rejects.toThrow(/append-only/i);
      await expect(
        sql`DELETE FROM public.goods_receipt_items WHERE goods_receipt_id = ${partial.goodsReceiptId!}`,
      ).rejects.toThrow(/append-only/i);
    } finally {
      await sql.end({ timeout: 5 });
    }

    // 8. RLS: sales_staff sees no POs, lines, or receipts at all.
    const { data: hiddenPos } = await sales
      .from("purchase_orders")
      .select("id")
      .eq("organization_id", orgId);
    expect(hiddenPos).toEqual([]);

    const { data: hiddenItems } = await sales
      .from("purchase_order_items")
      .select("id")
      .eq("organization_id", orgId);
    expect(hiddenItems).toEqual([]);

    const { data: hiddenReceipts } = await sales
      .from("goods_receipts")
      .select("id")
      .eq("organization_id", orgId);
    expect(hiddenReceipts).toEqual([]);

    const { data: hiddenReceiptItems } = await sales
      .from("goods_receipt_items")
      .select("id")
      .eq("organization_id", orgId);
    expect(hiddenReceiptItems).toEqual([]);

    // The analyst is deliberately read-only but still has SELECT visibility.
    const { data: analystPos } = await analyst
      .from("purchase_orders")
      .select("id")
      .eq("id", draft.purchaseOrderId);
    expect(analystPos?.length).toBe(1);

    const { data: analystItems } = await analyst
      .from("purchase_order_items")
      .select("id")
      .eq("purchase_order_id", draft.purchaseOrderId);
    expect(analystItems?.length).toBe(1);

    const { data: analystReceipts } = await analyst
      .from("goods_receipts")
      .select("id")
      .eq("purchase_order_id", draft.purchaseOrderId);
    expect(analystReceipts?.length).toBe(2);

    // 9. Destination manager sees the PO and receipts; unrelated manager does not.
    const { data: destVisible } = await mgrDest
      .from("purchase_orders")
      .select("id")
      .eq("id", draft.purchaseOrderId);
    expect(destVisible?.length).toBe(1);

    const { data: otherHidden } = await mgrOther
      .from("purchase_orders")
      .select("id")
      .eq("id", draft.purchaseOrderId);
    expect(otherHidden).toEqual([]);
  });

  it("rejects and cancels purchase orders under the documented status and reason gates", async () => {
    const { creator, approver, proc } = clients;

    const productId = await createActiveProduct(
      proc,
      `SKU-S09GATE-${runTag}`,
      "Stage09 Gate SKU",
    );
    const supplier = await createActiveSupplier(
      proc,
      `SUPGATE-${runTag}`,
      `Stage09 Gate Supplier ${runTag}`,
    );

    const { data: draftRaw } = await proc.rpc("fn_create_purchase_order", {
      p_supplier_id: supplier.supplierId,
      p_destination_branch_id: destBranchId,
      p_items: [{ productId, quantity: 1, unitCostMinor: 500 }],
    });
    const draft = draftRaw as unknown as ProcurementLifecycleResult;
    expect(
      (
        await proc.rpc("fn_submit_purchase_order", {
          p_purchase_order_id: draft.purchaseOrderId,
        })
      ).error,
    ).toBeNull();

    const { error: blankReasonErr } = await approver.rpc("fn_approve_purchase_order", {
      p_purchase_order_id: draft.purchaseOrderId,
      p_decision: false,
      p_reason: "   ",
    });
    expect(blankReasonErr?.code).toBe("22023");

    const { data: rejectedRaw, error: rejectedErr } = await approver.rpc(
      "fn_approve_purchase_order",
      {
        p_purchase_order_id: draft.purchaseOrderId,
        p_decision: false,
        p_reason: `Rejected by integration ${runTag}`,
      },
    );
    expect(rejectedErr).toBeNull();
    expect((rejectedRaw as unknown as ProcurementLifecycleResult).status).toBe(
      "REJECTED",
    );

    const { error: postRejectErr } = await approver.rpc("fn_approve_purchase_order", {
      p_purchase_order_id: draft.purchaseOrderId,
      p_decision: true,
      p_reason: "",
    });
    expect(postRejectErr?.code).toBe("P0001");
    expect(postRejectErr?.message).toContain("INVALID_STATE");

    // Cancel a fresh DRAFT and verify terminal immutability.
    const { data: cancelDraftRaw } = await creator.rpc("fn_create_purchase_order", {
      p_supplier_id: supplier.supplierId,
      p_destination_branch_id: destBranchId,
      p_items: [{ productId, quantity: 2, unitCostMinor: 500 }],
    });
    const cancelDraft = cancelDraftRaw as unknown as ProcurementLifecycleResult;

    const { error: blankCancelErr } = await creator.rpc("fn_cancel_purchase_order", {
      p_purchase_order_id: cancelDraft.purchaseOrderId,
      p_reason: "   ",
    });
    expect(blankCancelErr?.code).toBe("22023");

    const { data: cancelledRaw, error: cancelErr } = await creator.rpc(
      "fn_cancel_purchase_order",
      {
        p_purchase_order_id: cancelDraft.purchaseOrderId,
        p_reason: `Cancelled by integration ${runTag}`,
      },
    );
    expect(cancelErr).toBeNull();
    expect((cancelledRaw as unknown as ProcurementLifecycleResult).status).toBe(
      "CANCELLED",
    );

    const { error: postCancelErr } = await proc.rpc("fn_cancel_purchase_order", {
      p_purchase_order_id: cancelDraft.purchaseOrderId,
      p_reason: "Already cancelled",
    });
    expect(postCancelErr?.code).toBe("P0001");
    expect(postCancelErr?.message).toContain("INVALID_STATE");
  });
});
