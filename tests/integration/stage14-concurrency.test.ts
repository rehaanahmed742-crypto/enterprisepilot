import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./setup";
import type { RecordSaleResult } from "@/app/actions/sales";
import type { Database } from "@/types/database";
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
        ["agent_runs", "trg_agent_runs_immutable"],
        ["agent_steps", "trg_agent_steps_immutable"],
        ["proposal_versions", "trg_proposal_versions_immutable"],
        ["proposal_approvals", "trg_proposal_approvals_immutable"],
        ["proposal_executions", "trg_proposal_executions_immutable"],
      ] as const;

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
        "proposal_executions",
        "proposal_approvals",
        "proposal_versions",
        "proposals",
        "agent_steps",
        "agent_runs",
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

describe("Stage 14 concurrency: oversell races, idempotency races, parallel movements", () => {
  const runTag = randomUUID().slice(0, 8);
  const admin = createAdminClient();
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let orgId = "";
  let branchId = "";
  let productId = "";
  let actor: SupabaseClient<Database>;

  beforeAll(async () => {
    const org = await ensureOrganization(admin, {
      name: `Stage14 Org (${runTag})`,
      slug: `s14-org-${runTag}`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    });
    orgId = org.organization.id;
    createdOrgIds.push(orgId);

    branchId = (
      await ensureBranch(admin, {
        organizationId: orgId,
        code: `S14-${runTag}`,
        name: "Concurrency Branch",
      })
    ).branch.id;

    const email = `s14-${runTag}-admin@ep-test.enterprisepilot.test`;
    const { user } = await ensureAuthUser(admin, {
      email,
      password: TEST_PASSWORD,
      fullName: `Disposable s14 admin ${runTag}`,
      identityKind: "disposable_test",
      fixtureScope: `s14-${runTag}`,
    });
    createdUserIds.push(user.id);
    await ensureMembershipWithBranches(admin, {
      organizationId: orgId,
      userId: user.id,
      role: "org_admin",
      branchIds: [],
      isActive: true,
    });
    actor = await signInTestUser(email);

    const { data, error } = await actor.rpc("fn_upsert_product", {
      p_product_id: null,
      p_sku: `SKU-S14-${runTag}`,
      p_name: "Stage14 Concurrency SKU",
      p_description: null,
      p_category: "ConcurrencyTest",
      p_unit_price_minor: 1000,
      p_reorder_threshold: 0,
      p_is_active: true,
      p_expected_version: null,
    });
    if (error || !data) throw new Error(`Failed creating product: ${error?.message}`);
    productId = (data as { productId: string }).productId;
  });

  afterAll(async () => {
    await cleanupOrgsAndUsers(admin, createdOrgIds, createdUserIds);
  });

  async function seedStock(qty: number) {
    const { error } = await actor.rpc("fn_record_stock_movement", {
      p_branch_id: branchId,
      p_product_id: productId,
      p_delta: qty,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `s14-seed-${randomUUID()}`,
      p_notes: "Stage14 concurrency seed",
    });
    if (error) throw new Error(`Failed seeding stock: ${error.message}`);
  }

  async function availableQty(): Promise<number> {
    const sql = postgres(SUPABASE_DB_URL, {
      ssl: "require",
      max: 1,
      connect_timeout: 15,
      prepare: false,
    });
    try {
      const rows = await sql`
        SELECT available_qty FROM public.branch_stock
        WHERE organization_id = ${orgId}::uuid
          AND branch_id = ${branchId}::uuid
          AND product_id = ${productId}::uuid
      `;
      return Number(rows[0]?.available_qty ?? 0);
    } finally {
      await sql.end({ timeout: 5 });
    }
  }

  it("lets exactly one of two concurrent sales claim the last unit (no oversell, no negative stock)", async () => {
    await seedStock(1);
    expect(await availableQty()).toBe(1);

    const attempt = (key: string) =>
      actor.rpc("fn_record_sale", {
        p_branch_id: branchId,
        p_items: [{ productId, quantity: 1 }],
        p_idempotency_key: key,
        p_notes: "Stage14 oversell race",
      });

    const [a, b] = await Promise.all([
      attempt(`s14-race-a-${randomUUID()}`),
      attempt(`s14-race-b-${randomUUID()}`),
    ]);

    const successes = [a, b].filter((r) => !r.error && r.data);
    const failures = [a, b].filter((r) => r.error);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(`${failures[0]?.error?.message}`).toMatch(/INSUFFICIENT_STOCK/i);
    expect((successes[0]?.data as unknown as RecordSaleResult).saleId).toBeTypeOf(
      "string",
    );
    expect(await availableQty()).toBe(0);
  });

  it("deduplicates concurrent submissions sharing one idempotency key (single sale, single decrement)", async () => {
    await seedStock(2);
    expect(await availableQty()).toBe(2);

    const key = `s14-idem-${randomUUID()}`;
    const attempt = () =>
      actor.rpc("fn_record_sale", {
        p_branch_id: branchId,
        p_items: [{ productId, quantity: 1 }],
        p_idempotency_key: key,
        p_notes: "Stage14 idempotency race",
      });

    const [a, b] = await Promise.all([attempt(), attempt()]);
    expect(a.error).toBeNull();
    expect(b.error).toBeNull();
    const saleA = a.data as unknown as RecordSaleResult;
    const saleB = b.data as unknown as RecordSaleResult;
    expect(saleB.saleId).toBe(saleA.saleId);
    expect(await availableQty()).toBe(1);
  });

  it("applies parallel stock movements independently and reconciles the ledger", async () => {
    const before = await availableQty();
    const move = (delta: number) =>
      actor.rpc("fn_record_stock_movement", {
        p_branch_id: branchId,
        p_product_id: productId,
        p_delta: delta,
        p_reason_code: "CYCLE_COUNT",
        p_source_id: randomUUID(),
        p_idempotency_key: `s14-move-${randomUUID()}`,
        p_notes: "Stage14 parallel movement",
      });

    const results = await Promise.all([move(5), move(7), move(-2)]);
    for (const result of results) {
      expect(result.error).toBeNull();
    }
    expect(await availableQty()).toBe(before + 10);
  });
});
