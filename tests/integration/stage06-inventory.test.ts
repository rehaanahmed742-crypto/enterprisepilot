import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import type { Database, StockReasonCode } from "@/types/database";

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

describe("Stage 06 inventory catalog, ledger, concurrency, idempotency, and isolation", () => {
  const runTag = randomUUID().slice(0, 8);
  const admin = createAdminClient();
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let orgAId = "";
  let orgBId = "";
  let branchA1Id = "";
  let branchA2Id = "";
  let branchB1Id = "";

  const emails = {
    orgAAdmin: `s06-admin-a-${runTag}@ep-test.enterprisepilot.test`,
    orgAProc: `s06-proc-a-${runTag}@ep-test.enterprisepilot.test`,
    orgAMgrA1: `s06-mgr-a1-${runTag}@ep-test.enterprisepilot.test`,
    orgASalesA1: `s06-sales-a1-${runTag}@ep-test.enterprisepilot.test`,
    orgBAdmin: `s06-admin-b-${runTag}@ep-test.enterprisepilot.test`,
  };

  beforeAll(async () => {
    const orgA = await ensureOrganization(admin, {
      name: `Stage06 Org A (${runTag})`,
      slug: `s06-org-a-${runTag}`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    });
    orgAId = orgA.organization.id;
    createdOrgIds.push(orgAId);

    const orgB = await ensureOrganization(admin, {
      name: `Stage06 Org B (${runTag})`,
      slug: `s06-org-b-${runTag}`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/Chicago",
    });
    orgBId = orgB.organization.id;
    createdOrgIds.push(orgBId);

    branchA1Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: "S06-A1",
        name: "Branch A1",
      })
    ).branch.id;
    branchA2Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: "S06-A2",
        name: "Branch A2",
      })
    ).branch.id;
    branchB1Id = (
      await ensureBranch(admin, {
        organizationId: orgBId,
        code: "S06-B1",
        name: "Branch B1",
      })
    ).branch.id;

    const specs = [
      {
        email: emails.orgAAdmin,
        orgId: orgAId,
        role: "org_admin" as const,
        branches: [],
      },
      {
        email: emails.orgAProc,
        orgId: orgAId,
        role: "procurement_manager" as const,
        branches: [],
      },
      {
        email: emails.orgAMgrA1,
        orgId: orgAId,
        role: "branch_manager" as const,
        branches: [branchA1Id],
      },
      {
        email: emails.orgASalesA1,
        orgId: orgAId,
        role: "sales_staff" as const,
        branches: [branchA1Id],
      },
      {
        email: emails.orgBAdmin,
        orgId: orgBId,
        role: "org_admin" as const,
        branches: [],
      },
    ];

    for (const spec of specs) {
      const { user } = await ensureAuthUser(admin, {
        email: spec.email,
        password: TEST_PASSWORD,
        fullName: spec.email.split("@")[0] ?? spec.email,
        identityKind: "disposable_test",
        fixtureScope: `s06-test-${runTag}`,
      });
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
    const sql = postgres(SUPABASE_DB_URL, {
      ssl: "require",
      max: 1,
      connect_timeout: 15,
      prepare: false,
    });
    try {
      if (createdOrgIds.length > 0) {
        await sql.begin(async (tx) => {
          await tx`ALTER TABLE public.stock_ledger DISABLE TRIGGER trg_stock_ledger_immutable`;
          await tx`DELETE FROM public.stock_ledger WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`ALTER TABLE public.stock_ledger ENABLE TRIGGER trg_stock_ledger_immutable`;

          await tx`ALTER TABLE public.audit_logs DISABLE TRIGGER trg_audit_logs_immutable`;
          await tx`DELETE FROM public.audit_logs WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`ALTER TABLE public.audit_logs ENABLE TRIGGER trg_audit_logs_immutable`;

          await tx`DELETE FROM public.idempotency_keys WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`DELETE FROM public.branch_stock WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`DELETE FROM public.products WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`DELETE FROM public.member_branch_assignments WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`DELETE FROM public.organization_memberships WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`DELETE FROM public.branches WHERE organization_id = ANY(${createdOrgIds}::uuid[])`;
          await tx`DELETE FROM public.organizations WHERE id = ANY(${createdOrgIds}::uuid[])`;
        });
      }
    } finally {
      await sql.end({ timeout: 5 });
    }

    for (const userId of createdUserIds) {
      await admin.auth.admin.deleteUser(userId);
    }
  });

  it("enforces SKU uniqueness per org, optimistic version concurrency, archival preservation, and role controls", async () => {
    const procClient = await signInTestUser(emails.orgAProc);
    const mgrClient = await signInTestUser(emails.orgAMgrA1);
    const salesClient = await signInTestUser(emails.orgASalesA1);
    const orgBClient = await signInTestUser(emails.orgBAdmin);

    // Branch manager and sales_staff cannot manage catalog
    const { error: mgrUpsertErr } = await mgrClient.rpc("fn_upsert_product", {
      p_product_id: null,
      p_sku: "BLOCKED-SKU",
      p_name: "Blocked",
      p_description: null,
      p_category: null,
      p_unit_price_minor: 500,
      p_reorder_threshold: 2,
      p_is_active: true,
      p_expected_version: null,
    });
    expect(mgrUpsertErr?.code).toBe("42501");

    // Procurement manager creates SKU cleanly
    const { data: created, error: createErr } = await procClient.rpc(
      "fn_upsert_product",
      {
        p_product_id: null,
        p_sku: "SKU-BEANS-101",
        p_name: "Single Origin Espresso Beans",
        p_description: "1kg bag",
        p_category: "Coffee",
        p_unit_price_minor: 1850,
        p_reorder_threshold: 5,
        p_is_active: true,
        p_expected_version: null,
      },
    );
    expect(createErr).toBeNull();
    const product = created as { productId: string; version: number; sku: string };
    expect(product.sku).toBe("SKU-BEANS-101");
    expect(product.version).toBe(1);

    // Duplicate SKU within Org A fails cleanly
    const { error: dupErr } = await procClient.rpc("fn_upsert_product", {
      p_product_id: null,
      p_sku: "SKU-BEANS-101",
      p_name: "Duplicate SKU",
      p_description: null,
      p_category: null,
      p_unit_price_minor: 1000,
      p_reorder_threshold: 1,
      p_is_active: true,
      p_expected_version: null,
    });
    expect(dupErr?.message).toMatch(/VALIDATION_ERROR|already exists/i);

    // Same SKU in Org B is permitted (org-unique, not global-unique) and isolated to Branch B1
    const { data: orgBProd, error: orgBSkuErr } = await orgBClient.rpc(
      "fn_upsert_product",
      {
        p_product_id: null,
        p_sku: "SKU-BEANS-101",
        p_name: "Org B Beans",
        p_description: null,
        p_category: null,
        p_unit_price_minor: 2000,
        p_reorder_threshold: 3,
        p_is_active: true,
        p_expected_version: null,
      },
    );
    expect(orgBSkuErr).toBeNull();
    const { error: orgBLoadErr } = await orgBClient.rpc("fn_record_stock_movement", {
      p_branch_id: branchB1Id,
      p_product_id: (orgBProd as { productId: string }).productId,
      p_delta: 5,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-orgb-${runTag}`,
      p_notes: "Org B initial stock",
    });
    expect(orgBLoadErr).toBeNull();

    // Update product increments version; stale expected_version fails
    const { data: updated, error: updErr } = await procClient.rpc("fn_upsert_product", {
      p_product_id: product.productId,
      p_sku: "SKU-BEANS-101",
      p_name: "Single Origin Espresso Beans (Roasted)",
      p_description: "Updated weight",
      p_category: "Coffee",
      p_unit_price_minor: 1950,
      p_reorder_threshold: 6,
      p_is_active: true,
      p_expected_version: 1,
    });
    expect(updErr).toBeNull();
    expect((updated as { version: number }).version).toBe(2);

    const { error: staleErr } = await procClient.rpc("fn_upsert_product", {
      p_product_id: product.productId,
      p_sku: "SKU-BEANS-101",
      p_name: "Stale overwrite",
      p_description: null,
      p_category: null,
      p_unit_price_minor: 100,
      p_reorder_threshold: 1,
      p_is_active: true,
      p_expected_version: 1,
    });
    expect(staleErr?.message).toContain("STALE_STATE");

    // Branch manager receives stock in authorized Branch A1
    const { data: loadRes, error: loadErr } = await mgrClient.rpc(
      "fn_record_stock_movement",
      {
        p_branch_id: branchA1Id,
        p_product_id: product.productId,
        p_delta: 20,
        p_reason_code: "INITIAL_LOAD",
        p_source_id: randomUUID(),
        p_idempotency_key: `idem-load-${runTag}`,
        p_notes: "Opening pallet load",
      },
    );
    expect(loadErr).toBeNull();
    expect((loadRes as { availableQty: number }).availableQty).toBe(20);

    // Direct writes are denied to authenticated clients
    const { error: directInsertErr } = await procClient.from("products").insert({
      organization_id: orgAId,
      sku: "BYPASS-001",
      name: "Bypass",
      unit_price_minor: 100,
      created_by: randomUUID(),
      updated_by: randomUUID(),
    });
    expect(directInsertErr).toBeTruthy();

    // Archive preserves ledger history and blocks further adjustments
    const { error: archiveErr } = await procClient.rpc("fn_upsert_product", {
      p_product_id: product.productId,
      p_sku: "SKU-BEANS-101",
      p_name: "Single Origin Espresso Beans (Roasted)",
      p_description: "Discontinued",
      p_category: "Coffee",
      p_unit_price_minor: 1950,
      p_reorder_threshold: 6,
      p_is_active: false,
      p_expected_version: 2,
    });
    expect(archiveErr).toBeNull();

    const { data: keptLedger } = await salesClient
      .from("stock_ledger")
      .select("id, available_delta")
      .eq("product_id", product.productId)
      .eq("branch_id", branchA1Id);
    expect(keptLedger?.length).toBe(1);
    expect(keptLedger?.[0]?.available_delta).toBe(20);

    const { error: adjArchivedErr } = await mgrClient.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: product.productId,
      p_delta: 5,
      p_reason_code: "CYCLE_COUNT",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-arch-${runTag}`,
      p_notes: "Should fail on archived SKU",
    });
    expect(adjArchivedErr?.code).toBe("P0002");

    // Org B cannot read Org A's product
    const { data: orgBReadA } = await orgBClient
      .from("products")
      .select("id")
      .eq("id", product.productId);
    expect(orgBReadA).toEqual([]);
  });

  it("handles receiving, adjustments, reversal, idempotency, concurrency, isolation, and ledger reconciliation", async () => {
    const adminClient = await signInTestUser(emails.orgAAdmin);
    const procClient = await signInTestUser(emails.orgAProc);
    const mgrA1Client = await signInTestUser(emails.orgAMgrA1);
    const salesA1Client = await signInTestUser(emails.orgASalesA1);

    const { data: created } = await adminClient.rpc("fn_upsert_product", {
      p_product_id: null,
      p_sku: "SKU-GRINDER-202",
      p_name: "Commercial Grinder",
      p_description: null,
      p_category: "Hardware",
      p_unit_price_minor: 45000,
      p_reorder_threshold: 4,
      p_is_active: true,
      p_expected_version: null,
    });
    const productId = (created as { productId: string }).productId;

    // Procurement manager and sales_staff cannot adjust stock; branch manager A1 cannot adjust A2
    const { error: procAdjErr } = await procClient.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 10,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-proc-${runTag}`,
      p_notes: "Should fail",
    });
    expect(procAdjErr?.code).toBe("42501");

    const { error: salesAdjErr } = await salesA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 10,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-sales-${runTag}`,
      p_notes: "Should fail",
    });
    expect(salesAdjErr?.code).toBe("42501");

    const { error: crossBranchErr } = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA2Id,
      p_product_id: productId,
      p_delta: 10,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-cb-${runTag}`,
      p_notes: "Unauthorized Branch A2",
    });
    expect(crossBranchErr?.code).toBe("42501");

    // Missing/invalid reason code & invalid zero quantity & overflow rejected cleanly
    const { error: zeroErr } = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 0,
      p_reason_code: "CYCLE_COUNT",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-zero-${runTag}`,
      p_notes: "Zero test",
    });
    expect(zeroErr?.code).toBe("22023");

    const { error: badReasonErr } = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 5,
      p_reason_code: "UNSUPPORTED_REASON" as unknown as StockReasonCode,
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-reason-${runTag}`,
      p_notes: "Invalid reason test",
    });
    expect(badReasonErr?.code).toBe("22023");

    const { error: overflowErr } = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 1_500_000_000,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-overflow-${runTag}`,
      p_notes: "Overflow quantity test",
    });
    expect(overflowErr?.code).toBe("22023");

    // Idempotent receiving: same key returns same ledgerEntryId and applies once
    const sourceId = randomUUID();
    const idemKey = `idem-recv-10-${runTag}`;
    const first = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 10,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: sourceId,
      p_idempotency_key: idemKey,
      p_notes: "Initial shipment of 10",
    });
    expect(first.error).toBeNull();
    const replay = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 10,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: sourceId,
      p_idempotency_key: idemKey,
      p_notes: "Initial shipment of 10",
    });
    expect(replay.error).toBeNull();
    expect(replay.data).toEqual(first.data);

    // Same idempotency key with different delta fails IDEMPOTENCY_CONFLICT
    const conflict = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 15,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: sourceId,
      p_idempotency_key: idemKey,
      p_notes: "Initial shipment of 10",
    });
    expect(conflict.error?.message).toContain("IDEMPOTENCY_CONFLICT");

    // Reversal targeting a nonexistent ledger entry fails cleanly
    const { error: badRevErr } = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: -2,
      p_reason_code: "REVERSAL",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-badrev-${runTag}`,
      p_notes: "Invalid target",
    });
    expect(badRevErr?.code).toBe("P0002");

    // Damage write-off -3 leaves 7 units
    const dmg = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: -3,
      p_reason_code: "DAMAGE_WRITE_OFF",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-dmg-${runTag}`,
      p_notes: "Cracked hopper",
    });
    expect(dmg.error).toBeNull();
    const dmgLedgerId = (dmg.data as { ledgerEntryId: string; availableQty: number })
      .ledgerEntryId;
    expect((dmg.data as { availableQty: number }).availableQty).toBe(7);

    // Reverse 1 of the damaged units (+1) with valid source ledger entry reference
    const rev = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 1,
      p_reason_code: "REVERSAL",
      p_source_id: dmgLedgerId,
      p_idempotency_key: `idem-rev-${runTag}`,
      p_notes: "Recovered 1 unit from inspection",
    });
    expect(rev.error).toBeNull();
    expect((rev.data as { availableQty: number }).availableQty).toBe(8);

    // Concurrent decrements: 2 competing requests each try to deduct 6 out of 8 remaining units
    const [conc1, conc2] = await Promise.all([
      adminClient.rpc("fn_record_stock_movement", {
        p_branch_id: branchA1Id,
        p_product_id: productId,
        p_delta: -6,
        p_reason_code: "CYCLE_COUNT",
        p_source_id: randomUUID(),
        p_idempotency_key: `idem-c1-${runTag}`,
        p_notes: "Concurrent count 1",
      }),
      mgrA1Client.rpc("fn_record_stock_movement", {
        p_branch_id: branchA1Id,
        p_product_id: productId,
        p_delta: -6,
        p_reason_code: "CYCLE_COUNT",
        p_source_id: randomUUID(),
        p_idempotency_key: `idem-c2-${runTag}`,
        p_notes: "Concurrent count 2",
      }),
    ]);

    const successes = [conc1, conc2].filter((r) => !r.error);
    const failures = [conc1, conc2].filter((r) => Boolean(r.error));
    expect(successes.length).toBe(1);
    expect(failures.length).toBe(1);
    expect(failures[0]?.error?.message).toContain("INSUFFICIENT_STOCK");

    // Reconcile balance vs sum of stock_ledger entries
    const { data: balRow } = await adminClient
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", productId)
      .single();
    const { data: ledgerRows } = await adminClient
      .from("stock_ledger")
      .select("available_delta, in_transit_delta")
      .eq("branch_id", branchA1Id)
      .eq("product_id", productId);

    const ledgerSum = (ledgerRows ?? []).reduce((s, r) => s + r.available_delta, 0);
    expect(balRow?.available_qty).toBe(2);
    expect(ledgerSum).toBe(balRow?.available_qty);

    // Direct RPC enforces sign constraints on INITIAL_LOAD (+) and DAMAGE_WRITE_OFF (-)
    const { error: badInitErr } = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: -1,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-badinit-${runTag}`,
      p_notes: "Negative initial load rejected at DB",
    });
    expect(badInitErr?.code).toBe("22023");

    const { error: badDmgErr } = await mgrA1Client.rpc("fn_record_stock_movement", {
      p_branch_id: branchA1Id,
      p_product_id: productId,
      p_delta: 2,
      p_reason_code: "DAMAGE_WRITE_OFF",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-baddmg-${runTag}`,
      p_notes: "Positive damage write-off rejected at DB",
    });
    expect(badDmgErr?.code).toBe("22023");

    // Branch A1 manager cannot read Branch A2 stock or ledger after admin loads A2
    await adminClient.rpc("fn_record_stock_movement", {
      p_branch_id: branchA2Id,
      p_product_id: productId,
      p_delta: 9,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `idem-a2-${runTag}`,
      p_notes: "Branch A2 stock",
    });
    const { data: mgrSeeA2 } = await mgrA1Client
      .from("branch_stock")
      .select("id")
      .eq("branch_id", branchA2Id);
    expect(mgrSeeA2).toEqual([]);
  });
});
