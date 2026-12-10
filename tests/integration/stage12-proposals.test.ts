import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./setup";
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

interface ProposalResult {
  ok: boolean;
  proposalId: string;
  status: string;
  version?: number;
  payloadHash?: string;
}

describe("Stage 12 proposals, four-eyes approval, execution idempotency, and RLS", () => {
  const runTag = randomUUID().slice(0, 8);
  const admin = createAdminClient();
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let orgId = "";
  let sourceBranchId = "";
  let targetBranchId = "";

  const emails = {
    requester: `s12-${runTag}-requester@ep-test.enterprisepilot.test`,
    approver: `s12-${runTag}-approver@ep-test.enterprisepilot.test`,
    mgrSource: `s12-${runTag}-mgr-source@ep-test.enterprisepilot.test`,
    proc: `s12-${runTag}-proc@ep-test.enterprisepilot.test`,
    sales: `s12-${runTag}-sales@ep-test.enterprisepilot.test`,
    analyst: `s12-${runTag}-analyst@ep-test.enterprisepilot.test`,
  };

  type UserKey = keyof typeof emails;

  const clients = {} as Record<UserKey, SupabaseClient<Database>>;
  const userIds: Record<UserKey, string> = {
    requester: "",
    approver: "",
    mgrSource: "",
    proc: "",
    sales: "",
    analyst: "",
  };

  beforeAll(async () => {
    const org = await ensureOrganization(admin, {
      name: `Stage12 Org (${runTag})`,
      slug: `s12-org-${runTag}`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    });
    orgId = org.organization.id;
    createdOrgIds.push(orgId);

    sourceBranchId = (
      await ensureBranch(admin, {
        organizationId: orgId,
        code: `S12S-${runTag}`,
        name: "Source Branch",
      })
    ).branch.id;
    targetBranchId = (
      await ensureBranch(admin, {
        organizationId: orgId,
        code: `S12T-${runTag}`,
        name: "Target Branch",
      })
    ).branch.id;

    const specs: Array<{ key: UserKey; role: UserRole; branches: string[] }> = [
      { key: "requester", role: "org_admin", branches: [] },
      { key: "approver", role: "org_admin", branches: [] },
      { key: "mgrSource", role: "branch_manager", branches: [sourceBranchId] },
      { key: "proc", role: "procurement_manager", branches: [] },
      { key: "sales", role: "sales_staff", branches: [targetBranchId] },
      { key: "analyst", role: "read_only_analyst", branches: [] },
    ];

    for (const spec of specs) {
      const { user } = await ensureAuthUser(admin, {
        email: emails[spec.key],
        password: TEST_PASSWORD,
        fullName: `Disposable ${spec.key} ${runTag}`,
        identityKind: "disposable_test",
        fixtureScope: `s12-${runTag}`,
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

  async function createProduct(
    client: SupabaseClient<Database>,
    sku: string,
  ): Promise<string> {
    const { data, error } = await client.rpc("fn_upsert_product", {
      p_product_id: null,
      p_sku: sku,
      p_name: `Stage12 Product ${sku}`,
      p_description: null,
      p_category: "ProposalTest",
      p_unit_price_minor: 1000,
      p_reorder_threshold: 1,
      p_is_active: true,
      p_expected_version: null,
    });
    if (error || !data)
      throw new Error(`Failed creating product ${sku}: ${error?.message}`);
    return (data as { productId: string }).productId;
  }

  async function createSupplier(
    client: SupabaseClient<Database>,
    code: string,
  ): Promise<string> {
    const { data, error } = await client.rpc("fn_upsert_supplier", {
      p_supplier_id: null,
      p_code: code,
      p_name: `Stage12 Supplier ${code}`,
      p_lead_time_days: 2,
      p_contact_notes: null,
      p_is_active: true,
    });
    if (error || !data)
      throw new Error(`Failed creating supplier ${code}: ${error?.message}`);
    return (data as { supplierId: string }).supplierId;
  }

  async function seedStock(
    client: SupabaseClient<Database>,
    branchId: string,
    productId: string,
    qty: number,
  ) {
    const { error } = await client.rpc("fn_record_stock_movement", {
      p_branch_id: branchId,
      p_product_id: productId,
      p_delta: qty,
      p_reason_code: "INITIAL_LOAD",
      p_source_id: randomUUID(),
      p_idempotency_key: `s12-stock-${randomUUID()}`,
      p_notes: "Stage12 integration seed",
    });
    if (error) throw new Error(`Failed seeding stock: ${error.message}`);
  }

  async function createTransferProposal(
    client: SupabaseClient<Database>,
    productId: string,
    quantity: number,
    rationale: string,
    idempotencyKey: string | null = null,
  ): Promise<ProposalResult> {
    const { data, error } = await client.rpc("fn_create_proposal", {
      p_proposal_type: "TRANSFER_PROPOSAL",
      p_target_branch_id: targetBranchId,
      p_source_branch_id: sourceBranchId,
      p_payload: {
        type: "TRANSFER_PROPOSAL",
        targetBranchId,
        sourceBranchId,
        lines: [{ productId, quantity }],
        rationale,
        evidence: [],
      },
      p_rationale: rationale,
      p_evidence: [],
      p_agent_run_id: null,
      p_idempotency_key: idempotencyKey,
    });
    if (error || !data) throw new Error(`Failed creating proposal: ${error?.message}`);
    return data as unknown as ProposalResult;
  }

  it("rejects missing, null, and empty proposal lines on creation and edit", async () => {
    for (const payload of [{}, { lines: null }, { lines: [] }]) {
      const { data, error } = await clients.requester.rpc("fn_create_proposal", {
        p_proposal_type: "TRANSFER_PROPOSAL",
        p_target_branch_id: targetBranchId,
        p_source_branch_id: sourceBranchId,
        p_payload: payload,
        p_rationale: "Malformed line collection regression",
        p_evidence: [],
        p_agent_run_id: null,
        p_idempotency_key: `null-proposal-${randomUUID()}`,
      });
      expect(error?.code).toBe("22023");
      expect(data).toBeNull();
    }

    const productId = await createProduct(clients.requester, `NULL-${runTag}`);
    const proposal = await createTransferProposal(
      clients.requester,
      productId,
      1,
      "Valid proposal for malformed edit regression",
    );
    const edited = await clients.requester.rpc("fn_edit_proposal", {
      p_proposal_id: proposal.proposalId,
      p_expected_version: 1,
      p_payload: {},
      p_rationale: "Attempt to remove required lines",
      p_evidence: [],
    });
    expect(edited.error?.code).toBe("22023");
    expect(edited.data).toBeNull();

    const { data, error } = await clients.requester
      .from("proposals")
      .select("current_version, current_payload_hash, status")
      .eq("id", proposal.proposalId)
      .single();
    expect(error).toBeNull();
    expect(data?.current_version).toBe(1);
    expect(data?.current_payload_hash).toBe(proposal.payloadHash);
    expect(data?.status).toBe("PENDING_REVIEW");
  });

  it("runs the transfer proposal lifecycle: edit bumps version, four-eyes blocks self approval, peer approves, execution creates exactly one transfer", async () => {
    const { requester, approver } = clients;
    const productId = await createProduct(requester, `SKU-S12T-${runTag}`);
    await seedStock(requester, sourceBranchId, productId, 20);

    const created = await createTransferProposal(
      requester,
      productId,
      3,
      `Transfer proposal ${runTag}`,
    );
    expect(created.ok).toBe(true);
    expect(created.status).toBe("PENDING_REVIEW");
    expect(created.version).toBe(1);

    // Requester edits: version increments and the hash changes.
    const editedPayload = {
      type: "TRANSFER_PROPOSAL",
      targetBranchId,
      sourceBranchId,
      lines: [{ productId, quantity: 4 }],
      rationale: `Edited transfer ${runTag}`,
      evidence: [],
    };
    const { data: editedRaw, error: editErr } = await requester.rpc("fn_edit_proposal", {
      p_proposal_id: created.proposalId,
      p_expected_version: 1,
      p_payload: editedPayload,
      p_rationale: `Edited transfer ${runTag}`,
      p_evidence: [],
    });
    expect(editErr).toBeNull();
    const edited = editedRaw as unknown as ProposalResult;
    expect(edited.version).toBe(2);
    expect(edited.payloadHash).not.toBe(created.payloadHash);
    expect(edited.status).toBe("PENDING_REVIEW");

    // Four-eyes: the requester cannot approve their own proposal.
    const selfApproval = await requester.rpc("fn_approve_proposal", {
      p_proposal_id: created.proposalId,
      p_version: 2,
      p_payload_hash: edited.payloadHash!,
      p_decision: true,
      p_reason: "",
    });
    expect(selfApproval.error).not.toBeNull();
    expect(`${selfApproval.error?.message}`).toMatch(
      /SELF_APPROVAL|four-eyes|FORBIDDEN/i,
    );

    // Stale hash approval fails.
    const staleHash = await approver.rpc("fn_approve_proposal", {
      p_proposal_id: created.proposalId,
      p_version: 2,
      p_payload_hash: "0".repeat(64),
      p_decision: true,
      p_reason: "",
    });
    expect(staleHash.error).not.toBeNull();

    // Peer approves with the exact version/hash.
    const { data: approvedRaw, error: approveErr } = await approver.rpc(
      "fn_approve_proposal",
      {
        p_proposal_id: created.proposalId,
        p_version: 2,
        p_payload_hash: edited.payloadHash!,
        p_decision: true,
        p_reason: "",
      },
    );
    expect(approveErr).toBeNull();
    expect((approvedRaw as unknown as ProposalResult).status).toBe("APPROVED");

    // Execution creates the transfer once; the idempotent replay returns the same document.
    const idemKey = `s12-exec-${randomUUID()}`;
    const { data: execRaw, error: execErr } = await approver.rpc("fn_execute_proposal", {
      p_proposal_id: created.proposalId,
      p_version: 2,
      p_payload_hash: edited.payloadHash!,
      p_idempotency_key: idemKey,
    });
    expect(execErr).toBeNull();
    const executed = execRaw as unknown as {
      ok: boolean;
      status: string;
      documentType: string;
      documentId: string;
    };
    expect(executed.status).toBe("EXECUTED");
    expect(executed.documentType).toBe("TRANSFER");

    const replay = await approver.rpc("fn_execute_proposal", {
      p_proposal_id: created.proposalId,
      p_version: 2,
      p_payload_hash: edited.payloadHash!,
      p_idempotency_key: idemKey,
    });
    expect(replay.error).toBeNull();
    expect((replay.data as unknown as { documentId: string }).documentId).toBe(
      executed.documentId,
    );

    const sql = postgres(SUPABASE_DB_URL, {
      ssl: "require",
      max: 1,
      connect_timeout: 15,
      prepare: false,
    });
    try {
      const transfers = await sql`
        SELECT id, status FROM public.transfers
        WHERE organization_id = ${orgId}::uuid AND id = ${executed.documentId}::uuid
      `;
      expect(transfers).toHaveLength(1);
      const items = await sql`
        SELECT quantity FROM public.transfer_items
        WHERE organization_id = ${orgId}::uuid AND transfer_id = ${executed.documentId}::uuid
      `;
      expect(items).toHaveLength(1);
      expect(items[0]?.quantity).toBe(4);
      const proposal = await sql`
        SELECT status FROM public.proposals WHERE id = ${created.proposalId}::uuid
      `;
      expect(proposal[0]?.status).toBe("EXECUTED");
      // Terminal proposals reject further edits.
      const editAfterExecute = await requester.rpc("fn_edit_proposal", {
        p_proposal_id: created.proposalId,
        p_expected_version: 2,
        p_payload: editedPayload,
        p_rationale: "late edit",
        p_evidence: [],
      });
      expect(editAfterExecute.error).not.toBeNull();
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  it("executes an approved internal PO proposal into a purchase order, and rejects execution with a stale hash", async () => {
    const { requester, approver } = clients;
    const productId = await createProduct(requester, `SKU-S12P-${runTag}`);
    const supplierId = await createSupplier(requester, `SUP12-${runTag}`);
    // Execution re-validates the live supplier cost mapping against the payload.
    const { error: mappingErr } = await requester.rpc("fn_upsert_supplier_product", {
      p_supplier_id: supplierId,
      p_product_id: productId,
      p_default_unit_cost_minor: 250,
      p_is_preferred: true,
      p_is_active: true,
    });
    expect(mappingErr).toBeNull();

    const { data: createdRaw, error: createErr } = await requester.rpc(
      "fn_create_proposal",
      {
        p_proposal_type: "INTERNAL_PO_PROPOSAL",
        p_target_branch_id: targetBranchId,
        p_source_branch_id: null,
        p_payload: {
          type: "INTERNAL_PO_PROPOSAL",
          targetBranchId,
          supplierId,
          lines: [{ productId, quantity: 5, unitCostMinor: 250 }],
          rationale: `PO proposal ${runTag}`,
          evidence: [],
        },
        p_rationale: `PO proposal ${runTag}`,
        p_evidence: [],
        p_agent_run_id: null,
        p_idempotency_key: `s12-create-${randomUUID()}`,
      },
    );
    expect(createErr).toBeNull();
    const created = createdRaw as unknown as ProposalResult;

    const { data: approvedRaw, error: approveErr } = await approver.rpc(
      "fn_approve_proposal",
      {
        p_proposal_id: created.proposalId,
        p_version: created.version ?? 1,
        p_payload_hash: created.payloadHash!,
        p_decision: true,
        p_reason: "",
      },
    );
    expect(approveErr).toBeNull();
    expect((approvedRaw as unknown as ProposalResult).status).toBe("APPROVED");

    // Stale hash fails before any document is created.
    const stale = await approver.rpc("fn_execute_proposal", {
      p_proposal_id: created.proposalId,
      p_version: created.version ?? 1,
      p_payload_hash: "f".repeat(64),
      p_idempotency_key: `s12-exec-stale-${randomUUID()}`,
    });
    expect(stale.error).not.toBeNull();

    const { data: execRaw, error: execErr } = await approver.rpc("fn_execute_proposal", {
      p_proposal_id: created.proposalId,
      p_version: created.version ?? 1,
      p_payload_hash: created.payloadHash!,
      p_idempotency_key: `s12-exec-po-${randomUUID()}`,
    });
    expect(execErr).toBeNull();
    const executed = execRaw as unknown as {
      status: string;
      documentType: string;
      documentId: string;
    };
    expect(executed.status).toBe("EXECUTED");
    expect(executed.documentType).toBe("PURCHASE_ORDER");
  });

  it("rejects a proposal with a reason, keeps it terminal, and denies review by the requester", async () => {
    const { requester, approver } = clients;
    const productId = await createProduct(requester, `SKU-S12R-${runTag}`);
    const created = await createTransferProposal(
      requester,
      productId,
      1,
      `Reject me ${runTag}`,
    );

    const missingReason = await approver.rpc("fn_approve_proposal", {
      p_proposal_id: created.proposalId,
      p_version: 1,
      p_payload_hash: created.payloadHash!,
      p_decision: false,
      p_reason: "",
    });
    expect(missingReason.error).not.toBeNull();

    const { data: rejectedRaw, error: rejectErr } = await approver.rpc(
      "fn_approve_proposal",
      {
        p_proposal_id: created.proposalId,
        p_version: 1,
        p_payload_hash: created.payloadHash!,
        p_decision: false,
        p_reason: `Out of scope ${runTag}`,
      },
    );
    expect(rejectErr).toBeNull();
    expect((rejectedRaw as unknown as ProposalResult).status).toBe("REJECTED");

    const reReview = await approver.rpc("fn_approve_proposal", {
      p_proposal_id: created.proposalId,
      p_version: 1,
      p_payload_hash: created.payloadHash!,
      p_decision: true,
      p_reason: "",
    });
    expect(reReview.error).not.toBeNull();
  });

  it("enforces RLS and role gates: sales staff see nothing, analysts see but cannot review, source manager can review transfers only", async () => {
    const { requester, sales, analyst, mgrSource, proc } = clients;
    const productId = await createProduct(requester, `SKU-S12S-${runTag}`);
    const created = await createTransferProposal(
      requester,
      productId,
      1,
      `Scope ${runTag}`,
    );

    const salesVisible = await sales
      .from("proposals")
      .select("id")
      .eq("organization_id", orgId);
    expect(salesVisible.error).toBeNull();
    expect(salesVisible.data ?? []).toHaveLength(0);

    const analystVisible = await analyst
      .from("proposals")
      .select("id")
      .eq("organization_id", orgId)
      .eq("id", created.proposalId);
    expect(analystVisible.error).toBeNull();
    expect(analystVisible.data).toHaveLength(1);

    const analystReview = await analyst.rpc("fn_approve_proposal", {
      p_proposal_id: created.proposalId,
      p_version: 1,
      p_payload_hash: created.payloadHash!,
      p_decision: true,
      p_reason: "",
    });
    expect(analystReview.error).not.toBeNull();

    // The source branch manager can review the transfer...
    const { data: mgrApproved, error: mgrErr } = await mgrSource.rpc(
      "fn_approve_proposal",
      {
        p_proposal_id: created.proposalId,
        p_version: 1,
        p_payload_hash: created.payloadHash!,
        p_decision: true,
        p_reason: "",
      },
    );
    expect(mgrErr).toBeNull();
    expect((mgrApproved as unknown as ProposalResult).status).toBe("APPROVED");

    // ...but a procurement manager cannot review a transfer proposal.
    const productId2 = await createProduct(requester, `SKU-S12S2-${runTag}`);
    const second = await createTransferProposal(
      requester,
      productId2,
      1,
      `Scope 2 ${runTag}`,
    );
    const procReview = await proc.rpc("fn_approve_proposal", {
      p_proposal_id: second.proposalId,
      p_version: 1,
      p_payload_hash: second.payloadHash!,
      p_decision: true,
      p_reason: "",
    });
    expect(procReview.error).not.toBeNull();
    expect(`${procReview.error?.message}`).toMatch(/FORBIDDEN/i);
  });
});
