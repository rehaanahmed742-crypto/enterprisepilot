import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./setup";
import type { RecordReturnResult, RecordSaleResult } from "@/app/actions/sales";
import type { Database, Json, UserRole } from "@/types/database";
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

function createUntypedAdminClient(): SupabaseClient {
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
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
      ] as const;

      const orderedTables = [
        "audit_logs",
        "return_items",
        "returns",
        "sale_items",
        "sales",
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

async function createAndStockProduct(params: {
  procClient: SupabaseClient<Database>;
  mgrClient: SupabaseClient<Database>;
  sku: string;
  name: string;
  unitPriceMinor: number;
  branchId: string;
  initialQty: number;
  idemPrefix: string;
}): Promise<{ productId: string; version: number }> {
  const { data: prodData, error: prodErr } = await params.procClient.rpc(
    "fn_upsert_product",
    {
      p_product_id: null,
      p_sku: params.sku,
      p_name: params.name,
      p_description: null,
      p_category: "Test",
      p_unit_price_minor: params.unitPriceMinor,
      p_reorder_threshold: 2,
      p_is_active: true,
      p_expected_version: null,
    },
  );
  if (prodErr || !prodData) {
    throw new Error(`Failed creating product ${params.sku}: ${prodErr?.message}`);
  }
  const product = prodData as { productId: string; version: number };

  if (params.initialQty > 0) {
    const { error: stockErr } = await params.mgrClient.rpc("fn_record_stock_movement", {
      p_branch_id: params.branchId,
      p_product_id: product.productId,
      p_delta: params.initialQty,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `${params.idemPrefix}-load-${randomUUID().slice(0, 8)}`,
      p_notes: `Initial load for ${params.sku}`,
    });
    if (stockErr) {
      throw new Error(`Failed stocking product ${params.sku}: ${stockErr.message}`);
    }
  }

  return product;
}

describe("Stage 07 sales, returns, concurrency, idempotency, immutability, and isolation", () => {
  const runTag = randomUUID().slice(0, 8);
  const admin = createAdminClient();
  const untypedAdmin = createUntypedAdminClient();
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let orgAId = "";
  let orgBId = "";
  let branchA1Id = "";
  let branchA2Id = "";
  let branchB1Id = "";

  const emails = {
    orgAAdmin: `ep-test-${runTag}-admin-a@ep-test.enterprisepilot.test`,
    orgAProc: `ep-test-${runTag}-proc-a@ep-test.enterprisepilot.test`,
    orgAMgrA1: `ep-test-${runTag}-mgr-a1@ep-test.enterprisepilot.test`,
    orgASalesA1: `ep-test-${runTag}-sales-a1@ep-test.enterprisepilot.test`,
    orgAAnalyst: `ep-test-${runTag}-analyst-a@ep-test.enterprisepilot.test`,
    orgBAdmin: `ep-test-${runTag}-admin-b@ep-test.enterprisepilot.test`,
  };

  const userIds: Record<keyof typeof emails, string> = {
    orgAAdmin: "",
    orgAProc: "",
    orgAMgrA1: "",
    orgASalesA1: "",
    orgAAnalyst: "",
    orgBAdmin: "",
  };

  beforeAll(async () => {
    const orgA = await ensureOrganization(admin, {
      name: `Stage07 Org A (${runTag})`,
      slug: `ep-test-${runTag}-org-a`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    });
    orgAId = orgA.organization.id;
    createdOrgIds.push(orgAId);

    const orgB = await ensureOrganization(admin, {
      name: `Stage07 Org B (${runTag})`,
      slug: `ep-test-${runTag}-org-b`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/Chicago",
    });
    orgBId = orgB.organization.id;
    createdOrgIds.push(orgBId);

    branchA1Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: `A1-${runTag}`,
        name: "Branch A1",
      })
    ).branch.id;
    branchA2Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: `A2-${runTag}`,
        name: "Branch A2",
      })
    ).branch.id;
    branchB1Id = (
      await ensureBranch(admin, {
        organizationId: orgBId,
        code: `B1-${runTag}`,
        name: "Branch B1",
      })
    ).branch.id;

    const specs: Array<{
      key: keyof typeof emails;
      orgId: string;
      role: UserRole;
      branches: string[];
    }> = [
      { key: "orgAAdmin", orgId: orgAId, role: "org_admin", branches: [] },
      { key: "orgAProc", orgId: orgAId, role: "procurement_manager", branches: [] },
      { key: "orgAMgrA1", orgId: orgAId, role: "branch_manager", branches: [branchA1Id] },
      { key: "orgASalesA1", orgId: orgAId, role: "sales_staff", branches: [branchA1Id] },
      { key: "orgAAnalyst", orgId: orgAId, role: "read_only_analyst", branches: [] },
      { key: "orgBAdmin", orgId: orgBId, role: "org_admin", branches: [] },
    ];

    for (const spec of specs) {
      const { user } = await ensureAuthUser(admin, {
        email: emails[spec.key],
        password: TEST_PASSWORD,
        fullName: `Disposable ${spec.key} ${runTag}`,
        identityKind: "disposable_test",
        fixtureScope: `ep-test-${runTag}`,
      });
      userIds[spec.key] = user.id;
      createdUserIds.push(user.id);
      await ensureMembershipWithBranches(admin, {
        organizationId: spec.orgId,
        userId: user.id,
        role: spec.role,
        branchIds: spec.branches,
        isActive: true,
      });
    }
  });

  afterAll(async () => {
    await cleanupOrgsAndUsers(admin, createdOrgIds, createdUserIds);
  });

  it("rejects SQL NULL sale and return items through the authenticated RPC boundary", async () => {
    const client = await signInTestUser(emails.orgASalesA1);
    const sale = await client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: null,
      p_idempotency_key: `null-sale-${runTag}`,
      p_notes: "Null-input regression",
    });
    expect(sale.error?.code).toBe("22023");
    expect(sale.data).toBeNull();

    const returned = await client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: randomUUID(),
      p_items: null,
      p_reason: "Null-input regression",
      p_idempotency_key: `null-return-${runTag}`,
    });
    expect(returned.error?.code).toBe("22023");
    expect(returned.data).toBeNull();

    const { data, error } = await admin
      .from("sales")
      .select("id")
      .eq("organization_id", orgAId)
      .eq("idempotency_key", `null-sale-${runTag}`);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("enforces org isolation, branch isolation, role gates, direct-write rejection, and immutability triggers", async () => {
    const adminAClient = await signInTestUser(emails.orgAAdmin);
    const procAClient = await signInTestUser(emails.orgAProc);
    const mgrA1Client = await signInTestUser(emails.orgAMgrA1);
    const salesA1Client = await signInTestUser(emails.orgASalesA1);
    const analystAClient = await signInTestUser(emails.orgAAnalyst);
    const adminBClient = await signInTestUser(emails.orgBAdmin);

    const { productId: prodAId } = await createAndStockProduct({
      procClient: procAClient,
      mgrClient: mgrA1Client,
      sku: `SKU-ISO-${runTag}`,
      name: "Isolation Probe Item",
      unitPriceMinor: 2500,
      branchId: branchA1Id,
      initialQty: 12,
      idemPrefix: `iso-${runTag}`,
    });

    // Also load stock in A2 via org_admin so A2 has real data for isolation checks
    const { error: a2StockErr } = await adminAClient.rpc("fn_record_stock_movement", {
      p_branch_id: branchA2Id,
      p_product_id: prodAId,
      p_delta: 6,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `iso-a2-load-${runTag}`,
      p_notes: "Branch A2 stock",
    });
    expect(a2StockErr).toBeNull();

    // Positive control: sales_staff assigned to A1 records a sale and return on A1
    const { data: saleA1Raw, error: saleA1Err } = await salesA1Client.rpc(
      "fn_record_sale",
      {
        p_branch_id: branchA1Id,
        p_items: [{ productId: prodAId, quantity: 2 }],
        p_idempotency_key: `iso-sale-a1-${runTag}`,
        p_notes: "Assigned branch sale",
      },
    );
    expect(saleA1Err).toBeNull();
    const saleA1 = saleA1Raw as unknown as RecordSaleResult;
    const saleA1Item = saleA1.items[0];
    expect(saleA1Item).toBeDefined();
    if (!saleA1Item) throw new Error("Expected sale line item");

    const { data: retA1Raw, error: retA1Err } = await salesA1Client.rpc(
      "fn_record_return",
      {
        p_branch_id: branchA1Id,
        p_original_sale_id: saleA1.saleId,
        p_items: [
          { saleItemId: saleA1Item.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
        ],
        p_reason: "Isolation probe return",
        p_idempotency_key: `iso-ret-a1-${runTag}`,
      },
    );
    expect(retA1Err).toBeNull();
    const retA1 = retA1Raw as unknown as RecordReturnResult;
    const retA1Item = retA1.items[0];
    expect(retA1Item).toBeDefined();
    if (!retA1Item) throw new Error("Expected return line item");

    // Admin records a sale on Branch A2 for branch-scoping verification
    const { data: saleA2Raw, error: saleA2Err } = await adminAClient.rpc(
      "fn_record_sale",
      {
        p_branch_id: branchA2Id,
        p_items: [{ productId: prodAId, quantity: 1 }],
        p_idempotency_key: `iso-sale-a2-${runTag}`,
        p_notes: "Branch A2 sale",
      },
    );
    expect(saleA2Err).toBeNull();
    const saleA2 = saleA2Raw as unknown as RecordSaleResult;
    const saleA2Item = saleA2.items[0];
    expect(saleA2Item).toBeDefined();
    if (!saleA2Item) throw new Error("Expected A2 sale line item");

    // Branch isolation: A1-scoped sales_staff denied on A2 for sales, returns, and RLS reads
    const { error: cbSaleErr } = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA2Id,
      p_items: [{ productId: prodAId, quantity: 1 }],
      p_idempotency_key: `iso-cb-sale-${runTag}`,
      p_notes: null,
    });
    expect(cbSaleErr?.code).toBe("42501");

    const { error: cbRetErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA2Id,
      p_original_sale_id: saleA2.saleId,
      p_items: [
        { saleItemId: saleA2Item.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
      ],
      p_reason: "Unauthorized branch return",
      p_idempotency_key: `iso-cb-ret-${runTag}`,
    });
    expect(cbRetErr?.code).toBe("42501");

    const { data: salesReadA2 } = await salesA1Client
      .from("sales")
      .select("id")
      .eq("id", saleA2.saleId);
    expect(salesReadA2).toEqual([]);

    // Org A vs Org B isolation: RPCs on foreign branch fail 42501; own branch + foreign sale fails P0002
    const { error: orgBSaleOnAErr } = await adminBClient.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId: prodAId, quantity: 1 }],
      p_idempotency_key: `iso-orgb-sale-${runTag}`,
      p_notes: null,
    });
    expect(orgBSaleOnAErr?.code).toBe("42501");

    const { error: orgBRetOnAErr } = await adminBClient.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: saleA1.saleId,
      p_items: [
        { saleItemId: saleA1Item.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
      ],
      p_reason: "Cross-org branch attempt",
      p_idempotency_key: `iso-orgb-ret-a-${runTag}`,
    });
    expect(orgBRetOnAErr?.code).toBe("42501");

    const { error: orgBRetOwnBranchForeignSaleErr } = await adminBClient.rpc(
      "fn_record_return",
      {
        p_branch_id: branchB1Id,
        p_original_sale_id: saleA1.saleId,
        p_items: [
          { saleItemId: saleA1Item.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
        ],
        p_reason: "Cross-org sale ID probe",
        p_idempotency_key: `iso-orgb-ret-b-${runTag}`,
      },
    );
    expect(orgBRetOwnBranchForeignSaleErr?.code).toBe("P0002");

    // Org B RLS returns empty on Org A sales and returns
    const { data: orgBReadSales } = await adminBClient
      .from("sales")
      .select("id")
      .eq("id", saleA1.saleId);
    expect(orgBReadSales).toEqual([]);
    const { data: orgBReadReturns } = await adminBClient
      .from("returns")
      .select("id")
      .eq("id", retA1.returnId);
    expect(orgBReadReturns).toEqual([]);

    // Role restrictions: procurement_manager and read_only_analyst denied sale & return RPCs
    for (const [label, client] of [
      ["procurement_manager", procAClient],
      ["read_only_analyst", analystAClient],
    ] as const) {
      const { error: roleSaleErr } = await client.rpc("fn_record_sale", {
        p_branch_id: branchA1Id,
        p_items: [{ productId: prodAId, quantity: 1 }],
        p_idempotency_key: `iso-role-sale-${label}-${runTag}`,
        p_notes: null,
      });
      expect(roleSaleErr?.code, `${label} sale must fail 42501`).toBe("42501");

      const { error: roleRetErr } = await client.rpc("fn_record_return", {
        p_branch_id: branchA1Id,
        p_original_sale_id: saleA1.saleId,
        p_items: [
          { saleItemId: saleA1Item.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
        ],
        p_reason: `Disallowed ${label} return`,
        p_idempotency_key: `iso-role-ret-${label}-${runTag}`,
      });
      expect(roleRetErr?.code, `${label} return must fail 42501`).toBe("42501");
    }

    // Analyst can still read org sales via RLS
    const { data: analystRead } = await analystAClient
      .from("sales")
      .select("id")
      .eq("id", saleA1.saleId);
    expect(analystRead?.length).toBe(1);

    // Direct table write rejection for authenticated clients on all 4 Stage 07 tables
    const { error: insSaleErr } = await salesA1Client.from("sales").insert({
      organization_id: orgAId,
      branch_id: branchA1Id,
      currency_code: "USD",
      currency_minor_units: 2,
      total_minor: 100,
      created_by: userIds.orgASalesA1,
      idempotency_key: `direct-sale-${runTag}`,
    });
    expect(insSaleErr?.code).toBe("42501");

    const { error: insSaleItemErr } = await salesA1Client.from("sale_items").insert({
      organization_id: orgAId,
      branch_id: branchA1Id,
      sale_id: saleA1.saleId,
      product_id: prodAId,
      quantity: 1,
      unit_price_minor: 100,
      line_total_minor: 100,
    });
    expect(insSaleItemErr?.code).toBe("42501");

    const { error: insReturnErr } = await salesA1Client.from("returns").insert({
      organization_id: orgAId,
      branch_id: branchA1Id,
      original_sale_id: saleA1.saleId,
      total_refund_minor: 100,
      reason: "Direct insert probe",
      created_by: userIds.orgASalesA1,
      idempotency_key: `direct-ret-${runTag}`,
    });
    expect(insReturnErr?.code).toBe("42501");

    const { error: insReturnItemErr } = await salesA1Client.from("return_items").insert({
      organization_id: orgAId,
      return_id: retA1.returnId,
      sale_item_id: saleA1Item.saleItemId,
      product_id: prodAId,
      quantity: 1,
      condition: "RESTOCKABLE",
      unit_price_minor: 100,
      refund_amount_minor: 100,
    });
    expect(insReturnItemErr?.code).toBe("42501");

    // Immutability enforcement: service_role UPDATE and DELETE rejected on all 4 tables
    const { error: svcUpdSaleErr } = await untypedAdmin
      .from("sales")
      .update({ total_minor: 0 })
      .eq("id", saleA1.saleId);
    expect(svcUpdSaleErr?.code).toBe("42501");

    const { error: svcDelSaleErr } = await untypedAdmin
      .from("sales")
      .delete()
      .eq("id", saleA1.saleId);
    expect(svcDelSaleErr?.code).toBe("42501");

    const { error: svcUpdSaleItemErr } = await untypedAdmin
      .from("sale_items")
      .update({ unit_price_minor: 0 })
      .eq("id", saleA1Item.saleItemId);
    expect(svcUpdSaleItemErr?.code).toBe("42501");

    const { error: svcDelSaleItemErr } = await untypedAdmin
      .from("sale_items")
      .delete()
      .eq("id", saleA1Item.saleItemId);
    expect(svcDelSaleItemErr?.code).toBe("42501");

    const { error: svcUpdRetErr } = await untypedAdmin
      .from("returns")
      .update({ total_refund_minor: 0 })
      .eq("id", retA1.returnId);
    expect(svcUpdRetErr?.code).toBe("42501");

    const { error: svcDelRetErr } = await untypedAdmin
      .from("returns")
      .delete()
      .eq("id", retA1.returnId);
    expect(svcDelRetErr?.code).toBe("42501");

    const { error: svcUpdRetItemErr } = await untypedAdmin
      .from("return_items")
      .update({ refund_amount_minor: 0 })
      .eq("id", retA1Item.returnItemId);
    expect(svcUpdRetItemErr?.code).toBe("42501");

    const { error: svcDelRetItemErr } = await untypedAdmin
      .from("return_items")
      .delete()
      .eq("id", retA1Item.returnItemId);
    expect(svcDelRetItemErr?.code).toBe("42501");
  });

  it("preserves historical unit_price_minor snapshots across catalog price changes and rolls back multi-line stock failures atomically", async () => {
    const procAClient = await signInTestUser(emails.orgAProc);
    const mgrA1Client = await signInTestUser(emails.orgAMgrA1);
    const salesA1Client = await signInTestUser(emails.orgASalesA1);

    const { productId: prod1Id } = await createAndStockProduct({
      procClient: procAClient,
      mgrClient: mgrA1Client,
      sku: `SKU-SNAP-1-${runTag}`,
      name: "Price Snapshot Item",
      unitPriceMinor: 2500,
      branchId: branchA1Id,
      initialQty: 5,
      idemPrefix: `snap1-${runTag}`,
    });
    const { productId: prod2Id } = await createAndStockProduct({
      procClient: procAClient,
      mgrClient: mgrA1Client,
      sku: `SKU-SNAP-2-${runTag}`,
      name: "Rollback Short Item",
      unitPriceMinor: 1200,
      branchId: branchA1Id,
      initialQty: 1,
      idemPrefix: `snap2-${runTag}`,
    });

    // Historical sale at $25.00 (2500 minor units)
    const { data: saleRaw, error: saleErr } = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId: prod1Id, quantity: 2 }],
      p_idempotency_key: `snap-sale-${runTag}`,
      p_notes: "Initial price snapshot",
    });
    expect(saleErr).toBeNull();
    const sale = saleRaw as unknown as RecordSaleResult;
    const saleItem = sale.items[0];
    expect(saleItem).toBeDefined();
    if (!saleItem) throw new Error("Expected sale line item");
    expect(saleItem.unitPriceMinor).toBe(2500);
    expect(sale.totalMinor).toBe(5000);

    // Update catalog price to $40.00 (4000 minor units)
    const { error: priceUpdErr } = await procAClient.rpc("fn_upsert_product", {
      p_product_id: prod1Id,
      p_sku: `SKU-SNAP-1-${runTag}`,
      p_name: "Price Snapshot Item",
      p_description: null,
      p_category: "Test",
      p_unit_price_minor: 4000,
      p_reorder_threshold: 2,
      p_is_active: true,
      p_expected_version: 1,
    });
    expect(priceUpdErr).toBeNull();

    // Historical sale_items row stays 2500
    const { data: storedSaleItem } = await admin
      .from("sale_items")
      .select("unit_price_minor, line_total_minor")
      .eq("id", saleItem.saleItemId)
      .single();
    expect(storedSaleItem?.unit_price_minor).toBe(2500);
    expect(storedSaleItem?.line_total_minor).toBe(5000);

    // Return against historical sale refunds 2500, NOT the new 4000 catalog price
    const { data: retRaw, error: retErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: sale.saleId,
      p_items: [
        { saleItemId: saleItem.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
      ],
      p_reason: "Historical price refund check",
      p_idempotency_key: `snap-ret-${runTag}`,
    });
    expect(retErr).toBeNull();
    const ret = retRaw as unknown as RecordReturnResult;
    expect(ret.totalRefundMinor).toBe(2500);

    const { data: storedRetItem } = await admin
      .from("return_items")
      .select("unit_price_minor, refund_amount_minor")
      .eq("return_id", ret.returnId)
      .single();
    expect(storedRetItem?.unit_price_minor).toBe(2500);
    expect(storedRetItem?.refund_amount_minor).toBe(2500);

    // Remaining stock: prod1Id has 5 - 2 + 1 = 4, prod2Id has 1.
    // Attempt multi-line sale: prod1 wants 2 (succeeds check), prod2 wants 2 (fails INSUFFICIENT_STOCK).
    const { count: salesCountBefore } = await admin
      .from("sales")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgAId);
    const { count: ledgerCountBefore } = await admin
      .from("stock_ledger")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgAId);

    const { error: atomicFailErr } = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [
        { productId: prod1Id, quantity: 2 },
        { productId: prod2Id, quantity: 2 },
      ],
      p_idempotency_key: `atomic-fail-${runTag}`,
      p_notes: "Should roll back line 1 too",
    });
    expect(atomicFailErr?.code).toBe("P0001");
    expect(atomicFailErr?.message).toContain("INSUFFICIENT_STOCK");

    const { count: salesCountAfter } = await admin
      .from("sales")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgAId);
    const { count: ledgerCountAfter } = await admin
      .from("stock_ledger")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgAId);
    expect(salesCountAfter).toBe(salesCountBefore);
    expect(ledgerCountAfter).toBe(ledgerCountBefore);

    const { data: prod1Bal } = await admin
      .from("branch_stock")
      .select("available_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", prod1Id)
      .single();
    const { data: prod2Bal } = await admin
      .from("branch_stock")
      .select("available_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", prod2Id)
      .single();
    expect(prod1Bal?.available_qty).toBe(4);
    expect(prod2Bal?.available_qty).toBe(1);
  });

  it("prevents concurrent overselling, enforces idempotency replay/conflict, and validates malformed RPC payloads (22023)", async () => {
    const adminAClient = await signInTestUser(emails.orgAAdmin);
    const procAClient = await signInTestUser(emails.orgAProc);
    const mgrA1Client = await signInTestUser(emails.orgAMgrA1);
    const salesA1Client = await signInTestUser(emails.orgASalesA1);

    const { productId } = await createAndStockProduct({
      procClient: procAClient,
      mgrClient: mgrA1Client,
      sku: `SKU-CONC-${runTag}`,
      name: "Concurrency & Validation Probe",
      unitPriceMinor: 1500,
      branchId: branchA1Id,
      initialQty: 8,
      idemPrefix: `conc-${runTag}`,
    });

    // Concurrency overselling guard: two competing sales each requesting 6 of 8 available units
    const [conc1, conc2] = await Promise.all([
      salesA1Client.rpc("fn_record_sale", {
        p_branch_id: branchA1Id,
        p_items: [{ productId, quantity: 6 }],
        p_idempotency_key: `conc-sale-1-${runTag}`,
        p_notes: "Competitor 1",
      }),
      adminAClient.rpc("fn_record_sale", {
        p_branch_id: branchA1Id,
        p_items: [{ productId, quantity: 6 }],
        p_idempotency_key: `conc-sale-2-${runTag}`,
        p_notes: "Competitor 2",
      }),
    ]);

    const successes = [conc1, conc2].filter((r) => !r.error);
    const failures = [conc1, conc2].filter((r) => Boolean(r.error));
    expect(successes.length).toBe(1);
    expect(failures.length).toBe(1);
    expect(failures[0]?.error?.message).toContain("INSUFFICIENT_STOCK");

    const winnerSale = successes[0]?.data as unknown as RecordSaleResult;
    const winnerItem = winnerSale.items[0];
    expect(winnerItem).toBeDefined();
    if (!winnerItem) throw new Error("Expected winning sale item");

    // Idempotency replay & conflict for fn_record_sale (using the 2 remaining units)
    const saleIdemKey = `idem-sale-replay-${runTag}`;
    const firstSale = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId, quantity: 2 }],
      p_idempotency_key: saleIdemKey,
      p_notes: "Exact payload",
    });
    expect(firstSale.error).toBeNull();

    const replaySale = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId, quantity: 2 }],
      p_idempotency_key: saleIdemKey,
      p_notes: "Exact payload",
    });
    expect(replaySale.error).toBeNull();
    expect(replaySale.data).toEqual(firstSale.data);

    const conflictSale = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId, quantity: 1 }],
      p_idempotency_key: saleIdemKey,
      p_notes: "Exact payload",
    });
    expect(conflictSale.error?.message).toContain("IDEMPOTENCY_CONFLICT");

    // Idempotency replay & conflict for fn_record_return
    const retIdemKey = `idem-ret-replay-${runTag}`;
    const firstRet = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: winnerSale.saleId,
      p_items: [
        { saleItemId: winnerItem.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
      ],
      p_reason: "Idempotent return test",
      p_idempotency_key: retIdemKey,
    });
    expect(firstRet.error).toBeNull();

    const replayRet = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: winnerSale.saleId,
      p_items: [
        { saleItemId: winnerItem.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
      ],
      p_reason: "Idempotent return test",
      p_idempotency_key: retIdemKey,
    });
    expect(replayRet.error).toBeNull();
    expect(replayRet.data).toEqual(firstRet.data);

    const conflictRet = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: winnerSale.saleId,
      p_items: [
        { saleItemId: winnerItem.saleItemId, quantity: 2, condition: "RESTOCKABLE" },
      ],
      p_reason: "Idempotent return test",
      p_idempotency_key: retIdemKey,
    });
    expect(conflictRet.error?.message).toContain("IDEMPOTENCY_CONFLICT");

    // Validation errors (22023): missing/null condition, "9999999999" overflow qty, malformed UUID
    const { error: missingCondErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: winnerSale.saleId,
      p_items: [{ saleItemId: winnerItem.saleItemId, quantity: 1 }] as unknown as Json,
      p_reason: "Missing condition",
      p_idempotency_key: `val-missing-cond-${runTag}`,
    });
    expect(missingCondErr?.code).toBe("22023");

    const { error: nullCondErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: winnerSale.saleId,
      p_items: [
        { saleItemId: winnerItem.saleItemId, quantity: 1, condition: null },
      ] as unknown as Json,
      p_reason: "Null condition",
      p_idempotency_key: `val-null-cond-${runTag}`,
    });
    expect(nullCondErr?.code).toBe("22023");

    const { error: overflowSaleErr } = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId, quantity: "9999999999" }] as unknown as Json,
      p_idempotency_key: `val-ovf-sale-${runTag}`,
      p_notes: null,
    });
    expect(overflowSaleErr?.code).toBe("22023");

    const { error: overflowRetErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: winnerSale.saleId,
      p_items: [
        {
          saleItemId: winnerItem.saleItemId,
          quantity: "9999999999",
          condition: "RESTOCKABLE",
        },
      ] as unknown as Json,
      p_reason: "Overflow qty",
      p_idempotency_key: `val-ovf-ret-${runTag}`,
    });
    expect(overflowRetErr?.code).toBe("22023");

    const { error: badSaleUuidErr } = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId: "not-a-uuid", quantity: 1 }],
      p_idempotency_key: `val-uuid-sale-${runTag}`,
      p_notes: null,
    });
    expect(badSaleUuidErr?.code).toBe("22023");

    const { error: badRetUuidErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: winnerSale.saleId,
      p_items: [{ saleItemId: "not-a-uuid", quantity: 1, condition: "RESTOCKABLE" }],
      p_reason: "Bad sale item UUID",
      p_idempotency_key: `val-uuid-ret-${runTag}`,
    });
    expect(badRetUuidErr?.code).toBe("22023");
  });

  it("handles partial/full returns by condition, rejects excessive & concurrent over-returns, and reconciles stock_ledger", async () => {
    const adminAClient = await signInTestUser(emails.orgAAdmin);
    const procAClient = await signInTestUser(emails.orgAProc);
    const mgrA1Client = await signInTestUser(emails.orgAMgrA1);
    const salesA1Client = await signInTestUser(emails.orgASalesA1);

    const { productId } = await createAndStockProduct({
      procClient: procAClient,
      mgrClient: mgrA1Client,
      sku: `SKU-RET-${runTag}`,
      name: "Return Lifecycle Item",
      unitPriceMinor: 3000,
      branchId: branchA1Id,
      initialQty: 10,
      idemPrefix: `ret-${runTag}`,
    });

    // Sell 6 units -> available_qty becomes 4
    const { data: saleRaw, error: saleErr } = await salesA1Client.rpc("fn_record_sale", {
      p_branch_id: branchA1Id,
      p_items: [{ productId, quantity: 6 }],
      p_idempotency_key: `ret-sale-${runTag}`,
      p_notes: "Sale of 6 units",
    });
    expect(saleErr).toBeNull();
    const sale = saleRaw as unknown as RecordSaleResult;
    const saleItem = sale.items[0];
    expect(saleItem).toBeDefined();
    if (!saleItem) throw new Error("Expected sale line item");

    // Partial return 1: 2 RESTOCKABLE -> available_qty becomes 6; RETURN_RESTOCK (+2)
    const { data: retRestockRaw, error: retRestockErr } = await salesA1Client.rpc(
      "fn_record_return",
      {
        p_branch_id: branchA1Id,
        p_original_sale_id: sale.saleId,
        p_items: [
          { saleItemId: saleItem.saleItemId, quantity: 2, condition: "RESTOCKABLE" },
        ],
        p_reason: "Unopened items returned",
        p_idempotency_key: `ret-part1-${runTag}`,
      },
    );
    expect(retRestockErr).toBeNull();
    const retRestock = retRestockRaw as unknown as RecordReturnResult;
    const retRestockItem = retRestock.items[0];
    expect(retRestockItem).toBeDefined();
    if (!retRestockItem) throw new Error("Expected restock return item");

    const { data: balAfterRestock } = await admin
      .from("branch_stock")
      .select("available_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", productId)
      .single();
    expect(balAfterRestock?.available_qty).toBe(6);

    const { data: restockLedger } = await admin
      .from("stock_ledger")
      .select("reason_code, source_type, available_delta")
      .eq("source_type", "RETURN")
      .eq("source_id", retRestockItem.returnItemId)
      .single();
    expect(restockLedger?.reason_code).toBe("RETURN_RESTOCK");
    expect(restockLedger?.available_delta).toBe(2);

    // Partial return 2: 1 NON_RESTOCKABLE -> available_qty stays 6; RETURN_DAMAGED (0 delta)
    const { data: retDamagedRaw, error: retDamagedErr } = await salesA1Client.rpc(
      "fn_record_return",
      {
        p_branch_id: branchA1Id,
        p_original_sale_id: sale.saleId,
        p_items: [
          { saleItemId: saleItem.saleItemId, quantity: 1, condition: "NON_RESTOCKABLE" },
        ],
        p_reason: "Damaged seal",
        p_idempotency_key: `ret-part2-${runTag}`,
      },
    );
    expect(retDamagedErr).toBeNull();
    const retDamaged = retDamagedRaw as unknown as RecordReturnResult;
    const retDamagedItem = retDamaged.items[0];
    expect(retDamagedItem).toBeDefined();
    if (!retDamagedItem) throw new Error("Expected damaged return item");

    const { data: balAfterDamaged } = await admin
      .from("branch_stock")
      .select("available_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", productId)
      .single();
    expect(balAfterDamaged?.available_qty).toBe(6);

    const { data: damagedLedger } = await admin
      .from("stock_ledger")
      .select("reason_code, source_type, available_delta")
      .eq("source_type", "RETURN")
      .eq("source_id", retDamagedItem.returnItemId)
      .single();
    expect(damagedLedger?.reason_code).toBe("RETURN_DAMAGED");
    expect(damagedLedger?.available_delta).toBe(0);

    // 3 units remain eligible (6 - 2 - 1 = 3). Excessive return of 4 fails OVER_RETURN.
    const { error: overRetErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: sale.saleId,
      p_items: [
        { saleItemId: saleItem.saleItemId, quantity: 4, condition: "RESTOCKABLE" },
      ],
      p_reason: "Over-return check",
      p_idempotency_key: `ret-over-${runTag}`,
    });
    expect(overRetErr?.code).toBe("P0001");
    expect(overRetErr?.message).toContain("OVER_RETURN");

    // Concurrent returns each wanting 2 of the 3 remaining eligible units: 1 wins, 1 gets OVER_RETURN
    const [concRet1, concRet2] = await Promise.all([
      salesA1Client.rpc("fn_record_return", {
        p_branch_id: branchA1Id,
        p_original_sale_id: sale.saleId,
        p_items: [
          { saleItemId: saleItem.saleItemId, quantity: 2, condition: "RESTOCKABLE" },
        ],
        p_reason: "Concurrent return 1",
        p_idempotency_key: `ret-conc-1-${runTag}`,
      }),
      adminAClient.rpc("fn_record_return", {
        p_branch_id: branchA1Id,
        p_original_sale_id: sale.saleId,
        p_items: [
          { saleItemId: saleItem.saleItemId, quantity: 2, condition: "RESTOCKABLE" },
        ],
        p_reason: "Concurrent return 2",
        p_idempotency_key: `ret-conc-2-${runTag}`,
      }),
    ]);

    const retSuccesses = [concRet1, concRet2].filter((r) => !r.error);
    const retFailures = [concRet1, concRet2].filter((r) => Boolean(r.error));
    expect(retSuccesses.length).toBe(1);
    expect(retFailures.length).toBe(1);
    expect(retFailures[0]?.error?.message).toContain("OVER_RETURN");

    // Full return completion: return final 1 remaining eligible unit (NON_RESTOCKABLE) -> 0 left
    const { error: finalRetErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: sale.saleId,
      p_items: [
        { saleItemId: saleItem.saleItemId, quantity: 1, condition: "NON_RESTOCKABLE" },
      ],
      p_reason: "Final eligible unit",
      p_idempotency_key: `ret-final-${runTag}`,
    });
    expect(finalRetErr).toBeNull();

    // Any further return fails OVER_RETURN
    const { error: zeroEligErr } = await salesA1Client.rpc("fn_record_return", {
      p_branch_id: branchA1Id,
      p_original_sale_id: sale.saleId,
      p_items: [
        { saleItemId: saleItem.saleItemId, quantity: 1, condition: "RESTOCKABLE" },
      ],
      p_reason: "Zero eligible left",
      p_idempotency_key: `ret-zero-${runTag}`,
    });
    expect(zeroEligErr?.code).toBe("P0001");
    expect(zeroEligErr?.message).toContain("OVER_RETURN");

    // Reconcile all branch_stock rows in branchA1Id against SUM(stock_ledger.available_delta)
    const { data: stockRows } = await admin
      .from("branch_stock")
      .select("product_id, available_qty")
      .eq("organization_id", orgAId)
      .eq("branch_id", branchA1Id);
    const { data: ledgerRows } = await admin
      .from("stock_ledger")
      .select("product_id, available_delta")
      .eq("organization_id", orgAId)
      .eq("branch_id", branchA1Id);

    const ledgerSumByProduct = new Map<string, number>();
    for (const row of ledgerRows ?? []) {
      ledgerSumByProduct.set(
        row.product_id,
        (ledgerSumByProduct.get(row.product_id) ?? 0) + row.available_delta,
      );
    }

    expect((stockRows ?? []).length).toBeGreaterThanOrEqual(4);
    for (const stockRow of stockRows ?? []) {
      expect(stockRow.available_qty).toBe(
        ledgerSumByProduct.get(stockRow.product_id) ?? 0,
      );
    }

    // Specific expected final balance for SKU-RET: 10 initial - 6 sold + 2 restock + 0 damaged + 2 conc restock + 0 final = 8
    expect(ledgerSumByProduct.get(productId)).toBe(8);
  });
});
