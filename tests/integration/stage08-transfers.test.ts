import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "./setup";
import type { TransferLifecycleResult } from "@/app/actions/transfers";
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
        "transfer_items",
        "transfers",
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
  stockClient: SupabaseClient<Database>;
  sku: string;
  name: string;
  unitPriceMinor: number;
  stocks: Array<{ branchId: string; qty: number }>;
  idemPrefix: string;
}): Promise<{ productId: string }> {
  const { data: prodData, error: prodErr } = await params.procClient.rpc(
    "fn_upsert_product",
    {
      p_product_id: null,
      p_sku: params.sku,
      p_name: params.name,
      p_description: null,
      p_category: "TransfersTest",
      p_unit_price_minor: params.unitPriceMinor,
      p_reorder_threshold: 2,
      p_is_active: true,
      p_expected_version: null,
    },
  );
  if (prodErr || !prodData) {
    throw new Error(`Failed creating product ${params.sku}: ${prodErr?.message}`);
  }
  const product = prodData as { productId: string };

  for (const entry of params.stocks) {
    if (entry.qty > 0) {
      const { error: stockErr } = await params.stockClient.rpc(
        "fn_record_stock_movement",
        {
          p_branch_id: entry.branchId,
          p_product_id: product.productId,
          p_delta: entry.qty,
          p_reason_code: "INITIAL_LOAD",
          p_source_id: randomUUID(),
          p_idempotency_key: `${params.idemPrefix}-load-${randomUUID().slice(0, 8)}`,
          p_notes: `Initial load for ${params.sku}`,
        },
      );
      if (stockErr) {
        throw new Error(`Failed stocking product ${params.sku}: ${stockErr.message}`);
      }
    }
  }

  return product;
}

describe("Stage 08 inter-branch transfers, four-eyes, concurrency, ledger reconciliation, and isolation", () => {
  const runTag = randomUUID().slice(0, 8);
  const admin = createAdminClient();
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  let orgAId = "";
  let orgBId = "";
  let branchA1Id = "";
  let branchA2Id = "";
  let branchA3Id = "";
  let branchB1Id = "";

  const emails = {
    orgAAdmin: `s08-${runTag}-admin-a@ep-test.enterprisepilot.test`,
    orgAAdminPeer: `s08-${runTag}-admin-peer-a@ep-test.enterprisepilot.test`,
    orgAProc: `s08-${runTag}-proc-a@ep-test.enterprisepilot.test`,
    orgAMgrA1: `s08-${runTag}-mgr-a1@ep-test.enterprisepilot.test`,
    orgAMgrA2: `s08-${runTag}-mgr-a2@ep-test.enterprisepilot.test`,
    orgASalesA1: `s08-${runTag}-sales-a1@ep-test.enterprisepilot.test`,
    orgAAnalyst: `s08-${runTag}-analyst-a@ep-test.enterprisepilot.test`,
    orgBAdmin: `s08-${runTag}-admin-b@ep-test.enterprisepilot.test`,
  };

  type UserKey = keyof typeof emails;

  const userIds: Record<UserKey, string> = {
    orgAAdmin: "",
    orgAAdminPeer: "",
    orgAProc: "",
    orgAMgrA1: "",
    orgAMgrA2: "",
    orgASalesA1: "",
    orgAAnalyst: "",
    orgBAdmin: "",
  };

  const clients = {} as Record<UserKey, SupabaseClient<Database>>;

  beforeAll(async () => {
    const orgA = await ensureOrganization(admin, {
      name: `Stage08 Org A (${runTag})`,
      slug: `s08-org-a-${runTag}`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    });
    orgAId = orgA.organization.id;
    createdOrgIds.push(orgAId);

    const orgB = await ensureOrganization(admin, {
      name: `Stage08 Org B (${runTag})`,
      slug: `s08-org-b-${runTag}`,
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
    branchA3Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: `A3-${runTag}`,
        name: "Branch A3",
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
      key: UserKey;
      orgId: string;
      role: UserRole;
      branches: string[];
    }> = [
      { key: "orgAAdmin", orgId: orgAId, role: "org_admin", branches: [] },
      { key: "orgAAdminPeer", orgId: orgAId, role: "org_admin", branches: [] },
      { key: "orgAProc", orgId: orgAId, role: "procurement_manager", branches: [] },
      { key: "orgAMgrA1", orgId: orgAId, role: "branch_manager", branches: [branchA1Id] },
      { key: "orgAMgrA2", orgId: orgAId, role: "branch_manager", branches: [branchA2Id] },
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
        fixtureScope: `s08-${runTag}`,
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
      clients[spec.key] = await signInTestUser(emails[spec.key]);
    }
  });

  afterAll(async () => {
    await cleanupOrgsAndUsers(admin, createdOrgIds, createdUserIds);
  });

  it("rejects SQL NULL transfer items before creating a document", async () => {
    const client = await signInTestUser(emails.orgAAdmin);
    const { data, error } = await client.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: null,
    });
    expect(error?.code).toBe("22023");
    expect(data).toBeNull();
  });

  it("enforces role gates, org/branch isolation, cancellation matrix, RLS scoping, and direct-write rejection", async () => {
    const {
      orgAAdmin: adminA,
      orgAAdminPeer: adminAPeer,
      orgAProc: procA,
      orgAMgrA1: mgrA1,
      orgAMgrA2: mgrA2,
      orgASalesA1: salesA1,
      orgAAnalyst: analystA,
      orgBAdmin: adminB,
    } = clients;

    const { productId: prodIsoId } = await createAndStockProduct({
      procClient: procA,
      stockClient: adminA,
      sku: `SKU-ISO-${runTag}`,
      name: "Transfer Isolation Probe",
      unitPriceMinor: 2500,
      stocks: [
        { branchId: branchA1Id, qty: 12 },
        { branchId: branchA2Id, qty: 6 },
      ],
      idemPrefix: `iso-${runTag}`,
    });

    // 1. Role gates: sales_staff and read_only_analyst get 42501 on all transfer RPCs
    for (const [label, client] of [
      ["sales_staff", salesA1],
      ["read_only_analyst", analystA],
    ] as const) {
      const { error: createErr } = await client.rpc("fn_create_transfer", {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: prodIsoId, quantity: 1 }],
      });
      expect(createErr?.code, `${label} fn_create_transfer`).toBe("42501");

      const { error: submitErr } = await client.rpc("fn_submit_transfer", {
        p_transfer_id: randomUUID(),
      });
      expect(submitErr?.code, `${label} fn_submit_transfer`).toBe("42501");

      const { error: approveErr } = await client.rpc("fn_approve_transfer", {
        p_transfer_id: randomUUID(),
        p_decision: true,
        p_reason: "",
      });
      expect(approveErr?.code, `${label} fn_approve_transfer`).toBe("42501");

      const { error: cancelErr } = await client.rpc("fn_cancel_transfer", {
        p_transfer_id: randomUUID(),
        p_reason: "Unauthorized",
      });
      expect(cancelErr?.code, `${label} fn_cancel_transfer`).toBe("42501");

      const { error: dispatchErr } = await client.rpc("fn_dispatch_transfer", {
        p_transfer_id: randomUUID(),
        p_idempotency_key: `role-disp-${label}-${runTag}`,
      });
      expect(dispatchErr?.code, `${label} fn_dispatch_transfer`).toBe("42501");

      const { error: receiveErr } = await client.rpc("fn_receive_transfer", {
        p_transfer_id: randomUUID(),
        p_idempotency_key: `role-recv-${label}-${runTag}`,
      });
      expect(receiveErr?.code, `${label} fn_receive_transfer`).toBe("42501");
    }

    // 2. Branch manager isolation: mgrA2 (A2 only) cannot create or submit A1 -> A3
    const { error: mgrA2CreateA1A3Err } = await mgrA2.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA3Id,
      p_items: [{ productId: prodIsoId, quantity: 1 }],
    });
    expect(mgrA2CreateA1A3Err?.code).toBe("42501");

    const { data: a1ToA3DraftRaw, error: a1ToA3Err } = await mgrA1.rpc(
      "fn_create_transfer",
      {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA3Id,
        p_items: [{ productId: prodIsoId, quantity: 1 }],
      },
    );
    expect(a1ToA3Err).toBeNull();
    const a1ToA3Draft = a1ToA3DraftRaw as unknown as TransferLifecycleResult;

    const { error: mgrA2SubmitA1A3Err } = await mgrA2.rpc("fn_submit_transfer", {
      p_transfer_id: a1ToA3Draft.transferId,
    });
    expect(mgrA2SubmitA1A3Err?.code).toBe("42501");

    // mgrA2 cannot read A1 -> A3 transfer or its audit rows via RLS
    const { data: mgrA2HiddenTransfer } = await mgrA2
      .from("transfers")
      .select("id")
      .eq("id", a1ToA3Draft.transferId);
    expect(mgrA2HiddenTransfer).toEqual([]);

    const { data: mgrA2HiddenAudit } = await mgrA2
      .from("audit_logs")
      .select("id")
      .eq("entity_type", "transfer")
      .eq("entity_id", a1ToA3Draft.transferId);
    expect(mgrA2HiddenAudit).toEqual([]);

    // 3. Create A1 -> A2 transfer as procA and submit as mgrA1 to test destination & cancellation matrix
    const { data: procDraftRaw, error: procDraftErr } = await procA.rpc(
      "fn_create_transfer",
      {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: prodIsoId, quantity: 2 }],
      },
    );
    expect(procDraftErr).toBeNull();
    const procTransfer = procDraftRaw as unknown as TransferLifecycleResult;

    // procA cannot approve, dispatch, or receive
    const { error: procSubmitErr } = await procA.rpc("fn_submit_transfer", {
      p_transfer_id: procTransfer.transferId,
    });
    expect(procSubmitErr).toBeNull();

    const { error: procApproveErr } = await procA.rpc("fn_approve_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(procApproveErr?.code).toBe("42501");

    // mgrA2 (dest only) cannot approve A1 -> A2 (42501)
    const { error: mgrA2ApproveErr } = await mgrA2.rpc("fn_approve_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(mgrA2ApproveErr?.code).toBe("42501");

    // mgrA2 (dest non-creator) cannot cancel A1 -> A2 created by procA (42501)
    const { error: mgrA2CancelProcErr } = await mgrA2.rpc("fn_cancel_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_reason: "Dest non-creator attempt",
    });
    expect(mgrA2CancelProcErr?.code).toBe("42501");

    // Create A1 -> A2 by mgrA1 and verify mgrA2 cannot cancel it (42501) even if mgrA2 submits it (last_edited_by = mgrA2, created_by = mgrA1)
    const { data: mgrA1DraftRaw, error: mgrA1DraftErr } = await mgrA1.rpc(
      "fn_create_transfer",
      {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: prodIsoId, quantity: 1 }],
      },
    );
    expect(mgrA1DraftErr).toBeNull();
    const mgrA1Transfer = mgrA1DraftRaw as unknown as TransferLifecycleResult;

    // mgrA2 submits mgrA1's draft (allowed because dest manager can submit), setting last_edited_by = mgrA2
    const { error: mgrA2SubmitDestErr } = await mgrA2.rpc("fn_submit_transfer", {
      p_transfer_id: mgrA1Transfer.transferId,
    });
    expect(mgrA2SubmitDestErr).toBeNull();

    // mgrA2 STILL cannot cancel because created_by is mgrA1, not mgrA2!
    const { error: mgrA2CancelEditorErr } = await mgrA2.rpc("fn_cancel_transfer", {
      p_transfer_id: mgrA1Transfer.transferId,
      p_reason: "Editor at dest should not cancel",
    });
    expect(mgrA2CancelEditorErr?.code).toBe("42501");

    // Approve procTransfer via adminA, then verify:
    // - procA cannot cancel own transfer once APPROVED (42501)
    // - mgrA2 (dest only) cannot dispatch A1 -> A2 (42501)
    const { error: approveProcErr } = await adminA.rpc("fn_approve_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(approveProcErr).toBeNull();

    const { error: procCancelApprovedErr } = await procA.rpc("fn_cancel_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_reason: "Proc cannot cancel after approval",
    });
    expect(procCancelApprovedErr?.code).toBe("42501");

    const { error: mgrA2DispatchErr } = await mgrA2.rpc("fn_dispatch_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_idempotency_key: `iso-mgrA2-disp-${runTag}`,
    });
    expect(mgrA2DispatchErr?.code).toBe("42501");

    const { error: procDispatchErr } = await procA.rpc("fn_dispatch_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_idempotency_key: `iso-proc-disp-${runTag}`,
    });
    expect(procDispatchErr?.code).toBe("42501");

    // 4. Create A2 -> A1 transfer (mgrA2 is source), approve via adminAPeer, dispatch via mgrA2,
    //    then verify mgrA2 CANNOT receive A2 -> A1 (42501) while mgrA1 CAN receive!
    const { data: revCreateRaw, error: revCreateErr } = await mgrA2.rpc(
      "fn_create_transfer",
      {
        p_source_branch_id: branchA2Id,
        p_destination_branch_id: branchA1Id,
        p_items: [{ productId: prodIsoId, quantity: 1 }],
      },
    );
    expect(revCreateErr).toBeNull();
    const revTransfer = revCreateRaw as unknown as TransferLifecycleResult;

    const { error: revSubmitErr } = await mgrA2.rpc("fn_submit_transfer", {
      p_transfer_id: revTransfer.transferId,
    });
    expect(revSubmitErr).toBeNull();

    const { error: revApproveErr } = await adminAPeer.rpc("fn_approve_transfer", {
      p_transfer_id: revTransfer.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(revApproveErr).toBeNull();

    const { error: revDispatchErr } = await mgrA2.rpc("fn_dispatch_transfer", {
      p_transfer_id: revTransfer.transferId,
      p_idempotency_key: `iso-rev-disp-${runTag}`,
    });
    expect(revDispatchErr).toBeNull();

    const { error: mgrA2ReceiveOwnSourceErr } = await mgrA2.rpc("fn_receive_transfer", {
      p_transfer_id: revTransfer.transferId,
      p_idempotency_key: `iso-mgrA2-recv-${runTag}`,
    });
    expect(mgrA2ReceiveOwnSourceErr?.code).toBe("42501");

    const { error: procReceiveErr } = await procA.rpc("fn_receive_transfer", {
      p_transfer_id: revTransfer.transferId,
      p_idempotency_key: `iso-proc-recv-${runTag}`,
    });
    expect(procReceiveErr?.code).toBe("42501");

    const { error: mgrA1ReceiveRevErr } = await mgrA1.rpc("fn_receive_transfer", {
      p_transfer_id: revTransfer.transferId,
      p_idempotency_key: `iso-mgrA1-recv-${runTag}`,
    });
    expect(mgrA1ReceiveRevErr).toBeNull();

    // 5. Positive control: mgrA2 CAN cancel A1 -> A2 DRAFT and REQUESTED transfers that mgrA2 created
    const { data: mgrA2OwnDraftRaw, error: mgrA2OwnDraftErr } = await mgrA2.rpc(
      "fn_create_transfer",
      {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: prodIsoId, quantity: 1 }],
      },
    );
    expect(mgrA2OwnDraftErr).toBeNull();
    const mgrA2OwnDraft = mgrA2OwnDraftRaw as unknown as TransferLifecycleResult;

    const { data: mgrA2CancelDraftRaw, error: mgrA2CancelDraftErr } = await mgrA2.rpc(
      "fn_cancel_transfer",
      {
        p_transfer_id: mgrA2OwnDraft.transferId,
        p_reason: "Dest creator cancels own DRAFT",
      },
    );
    expect(mgrA2CancelDraftErr).toBeNull();
    expect((mgrA2CancelDraftRaw as unknown as TransferLifecycleResult).status).toBe(
      "CANCELLED",
    );

    const { data: mgrA2OwnReqRaw, error: mgrA2OwnReqErr } = await mgrA2.rpc(
      "fn_create_transfer",
      {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: prodIsoId, quantity: 1 }],
      },
    );
    expect(mgrA2OwnReqErr).toBeNull();
    const mgrA2OwnReq = mgrA2OwnReqRaw as unknown as TransferLifecycleResult;

    expect(
      (
        await mgrA2.rpc("fn_submit_transfer", {
          p_transfer_id: mgrA2OwnReq.transferId,
        })
      ).error,
    ).toBeNull();

    const { data: mgrA2CancelReqRaw, error: mgrA2CancelReqErr } = await mgrA2.rpc(
      "fn_cancel_transfer",
      {
        p_transfer_id: mgrA2OwnReq.transferId,
        p_reason: "Dest creator cancels own REQUESTED",
      },
    );
    expect(mgrA2CancelReqErr).toBeNull();
    expect((mgrA2CancelReqRaw as unknown as TransferLifecycleResult).status).toBe(
      "CANCELLED",
    );

    // 6. RLS visibility checks:
    // - mgrA2 CAN see A1 -> A2 transfers & transfer audit logs
    // - salesA1 gets [] on transfers, transfer_items, and transfer audit_logs
    // - adminB gets [] on Org A transfers, transfer_items, and audit_logs, and P0002 on Org A transfer IDs
    const { data: mgrA2Visible } = await mgrA2
      .from("transfers")
      .select("id")
      .eq("id", procTransfer.transferId);
    expect(mgrA2Visible?.length).toBe(1);

    const { data: mgrA2Audit } = await mgrA2
      .from("audit_logs")
      .select("id, action")
      .eq("entity_type", "transfer")
      .eq("entity_id", procTransfer.transferId);
    expect((mgrA2Audit ?? []).length).toBeGreaterThanOrEqual(3);

    const { data: salesTransfers } = await salesA1
      .from("transfers")
      .select("id")
      .eq("organization_id", orgAId);
    expect(salesTransfers).toEqual([]);

    const { data: salesTransferItems } = await salesA1
      .from("transfer_items")
      .select("id")
      .eq("organization_id", orgAId);
    expect(salesTransferItems).toEqual([]);

    const { data: salesAudits } = await salesA1
      .from("audit_logs")
      .select("id")
      .eq("organization_id", orgAId);
    expect(salesAudits).toEqual([]);

    const { data: orgBTransfers } = await adminB
      .from("transfers")
      .select("id")
      .eq("id", procTransfer.transferId);
    expect(orgBTransfers).toEqual([]);

    const { data: orgBItems } = await adminB
      .from("transfer_items")
      .select("id")
      .eq("transfer_id", procTransfer.transferId);
    expect(orgBItems).toEqual([]);

    const { data: orgBAudits } = await adminB
      .from("audit_logs")
      .select("id")
      .eq("entity_id", procTransfer.transferId);
    expect(orgBAudits).toEqual([]);

    const { error: orgBCreateOnAErr } = await adminB.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [{ productId: prodIsoId, quantity: 1 }],
    });
    expect(orgBCreateOnAErr?.code).toBe("P0002");

    const { error: orgBCreateMixedErr } = await adminB.rpc("fn_create_transfer", {
      p_source_branch_id: branchB1Id,
      p_destination_branch_id: branchA1Id,
      p_items: [{ productId: prodIsoId, quantity: 1 }],
    });
    expect(orgBCreateMixedErr?.code).toBe("P0002");

    const { error: orgBSubmitErr } = await adminB.rpc("fn_submit_transfer", {
      p_transfer_id: procTransfer.transferId,
    });
    expect(orgBSubmitErr?.code).toBe("P0002");

    const { error: orgBApproveErr } = await adminB.rpc("fn_approve_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(orgBApproveErr?.code).toBe("P0002");

    const { error: orgBDispatchErr } = await adminB.rpc("fn_dispatch_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_idempotency_key: `orgb-disp-${runTag}`,
    });
    expect(orgBDispatchErr?.code).toBe("P0002");

    const { error: orgBReceiveErr } = await adminB.rpc("fn_receive_transfer", {
      p_transfer_id: procTransfer.transferId,
      p_idempotency_key: `orgb-recv-${runTag}`,
    });
    expect(orgBReceiveErr?.code).toBe("P0002");

    // 7. Direct table write rejection (42501) on transfers & transfer_items
    const { error: directInsTransferErr } = await adminA.from("transfers").insert({
      organization_id: orgAId,
      source_branch_id: branchA1Id,
      destination_branch_id: branchA2Id,
      status: "DRAFT",
      created_by: userIds.orgAAdmin,
    });
    expect(directInsTransferErr?.code).toBe("42501");

    const { error: directInsItemErr } = await adminA.from("transfer_items").insert({
      organization_id: orgAId,
      transfer_id: procTransfer.transferId,
      product_id: prodIsoId,
      quantity: 1,
    });
    expect(directInsItemErr?.code).toBe("42501");

    const untypedAdminA = adminA as unknown as SupabaseClient;
    const { error: directUpdTransferErr } = await untypedAdminA
      .from("transfers")
      .update({ status: "RECEIVED" })
      .eq("id", procTransfer.transferId);
    expect(directUpdTransferErr?.code).toBe("42501");

    const { error: directDelItemErr } = await untypedAdminA
      .from("transfer_items")
      .delete()
      .eq("transfer_id", procTransfer.transferId);
    expect(directDelItemErr?.code).toBe("42501");
  });

  it("executes full happy-path lifecycle, enforces four-eyes & in-transit non-sellability, verifies idempotency, and reconciles ledger", async () => {
    const {
      orgAAdmin: adminA,
      orgAAdminPeer: adminAPeer,
      orgAProc: procA,
      orgAMgrA1: mgrA1,
      orgAMgrA2: mgrA2,
    } = clients;

    const { productId: prod1Id } = await createAndStockProduct({
      procClient: procA,
      stockClient: adminA,
      sku: `SKU-LIFE1-${runTag}`,
      name: "Lifecycle Item One",
      unitPriceMinor: 2000,
      stocks: [{ branchId: branchA1Id, qty: 10 }],
      idemPrefix: `life1-${runTag}`,
    });

    const { productId: prod2Id } = await createAndStockProduct({
      procClient: procA,
      stockClient: adminA,
      sku: `SKU-LIFE2-${runTag}`,
      name: "Lifecycle Item Two",
      unitPriceMinor: 3500,
      stocks: [
        { branchId: branchA1Id, qty: 8 },
        { branchId: branchA2Id, qty: 2 },
      ],
      idemPrefix: `life2-${runTag}`,
    });

    // 1. mgrA1 creates DRAFT with duplicate productIds -> merged & zero stock change
    const { data: draftRaw, error: draftErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [
        { productId: prod2Id, quantity: 3 },
        { productId: prod1Id, quantity: 2 },
        { productId: prod1Id, quantity: 2 },
      ],
    });
    expect(draftErr).toBeNull();
    const draft = draftRaw as unknown as TransferLifecycleResult;
    expect(draft.status).toBe("DRAFT");
    expect(draft.version).toBe(1);

    const { data: mergedItems } = await admin
      .from("transfer_items")
      .select("product_id, quantity")
      .eq("transfer_id", draft.transferId)
      .order("product_id", { ascending: true });
    expect(mergedItems?.length).toBe(2);
    expect(mergedItems?.find((i) => i.product_id === prod1Id)?.quantity).toBe(4);
    expect(mergedItems?.find((i) => i.product_id === prod2Id)?.quantity).toBe(3);

    const { data: a1Prod1Before } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", prod1Id)
      .single();
    expect(a1Prod1Before).toEqual({ available_qty: 10, in_transit_qty: 0 });

    const { data: a2Prod1Before } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA2Id)
      .eq("product_id", prod1Id)
      .maybeSingle();
    expect(a2Prod1Before).toBeNull();

    // 2. Submit -> REQUESTED
    const { data: reqRaw, error: reqErr } = await mgrA1.rpc("fn_submit_transfer", {
      p_transfer_id: draft.transferId,
    });
    expect(reqErr).toBeNull();
    const requested = reqRaw as unknown as TransferLifecycleResult;
    expect(requested.status).toBe("REQUESTED");
    expect(requested.version).toBe(2);

    // Creator self-approval blocked (P0001 SELF_APPROVAL_FORBIDDEN)
    const { error: mgrSelfApproveErr } = await mgrA1.rpc("fn_approve_transfer", {
      p_transfer_id: draft.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(mgrSelfApproveErr?.code).toBe("P0001");
    expect(mgrSelfApproveErr?.message).toContain("SELF_APPROVAL_FORBIDDEN");

    // Editor self-approval check: procA creates DRAFT, mgrA1 submits (last_edited_by = mgrA1), mgrA1 fails SELF_APPROVAL_FORBIDDEN;
    // also orgAAdmin creating/submitting fails SELF_APPROVAL_FORBIDDEN for orgAAdmin itself.
    const { data: editorDraftRaw } = await procA.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [{ productId: prod1Id, quantity: 1 }],
    });
    const editorDraft = editorDraftRaw as unknown as TransferLifecycleResult;
    expect(
      (await mgrA1.rpc("fn_submit_transfer", { p_transfer_id: editorDraft.transferId }))
        .error,
    ).toBeNull();

    const { error: editorApproveErr } = await mgrA1.rpc("fn_approve_transfer", {
      p_transfer_id: editorDraft.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(editorApproveErr?.code).toBe("P0001");
    expect(editorApproveErr?.message).toContain("SELF_APPROVAL_FORBIDDEN");

    // Admin self-approval block check on separate probe transfer
    const { data: adminSelfDraftRaw } = await adminA.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [{ productId: prod1Id, quantity: 1 }],
    });
    const adminSelfDraft = adminSelfDraftRaw as unknown as TransferLifecycleResult;
    expect(
      (
        await adminA.rpc("fn_submit_transfer", {
          p_transfer_id: adminSelfDraft.transferId,
        })
      ).error,
    ).toBeNull();

    const { error: adminSelfApproveErr } = await adminA.rpc("fn_approve_transfer", {
      p_transfer_id: adminSelfDraft.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(adminSelfApproveErr?.code).toBe("P0001");
    expect(adminSelfApproveErr?.message).toContain("SELF_APPROVAL_FORBIDDEN");

    // Clean up probe transfers cleanly via peer admin
    expect(
      (
        await adminAPeer.rpc("fn_cancel_transfer", {
          p_transfer_id: editorDraft.transferId,
          p_reason: "Cleanup editor probe",
        })
      ).error,
    ).toBeNull();
    expect(
      (
        await adminAPeer.rpc("fn_cancel_transfer", {
          p_transfer_id: adminSelfDraft.transferId,
          p_reason: "Cleanup admin self probe",
        })
      ).error,
    ).toBeNull();

    // 3. Peer approval -> APPROVED with zero stock change / zero reservation
    const { data: approvedRaw, error: approvedErr } = await adminAPeer.rpc(
      "fn_approve_transfer",
      {
        p_transfer_id: draft.transferId,
        p_decision: true,
        p_reason: "",
      },
    );
    expect(approvedErr).toBeNull();
    const approved = approvedRaw as unknown as TransferLifecycleResult;
    expect(approved.status).toBe("APPROVED");
    expect(approved.version).toBe(3);

    const { data: a1Prod1AfterApprove } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", prod1Id)
      .single();
    expect(a1Prod1AfterApprove).toEqual({ available_qty: 10, in_transit_qty: 0 });

    const { data: a2Prod2AfterApprove } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA2Id)
      .eq("product_id", prod2Id)
      .single();
    expect(a2Prod2AfterApprove).toEqual({ available_qty: 2, in_transit_qty: 0 });

    // 4. Dispatch -> DISPATCHED; source available reduced, dest in_transit increased, dest available unchanged
    const dispatchIdemKey = `life-dispatch-${runTag}`;
    const { data: dispatchedRaw, error: dispatchErr } = await mgrA1.rpc(
      "fn_dispatch_transfer",
      {
        p_transfer_id: draft.transferId,
        p_idempotency_key: dispatchIdemKey,
      },
    );
    expect(dispatchErr).toBeNull();
    const dispatched = dispatchedRaw as unknown as TransferLifecycleResult;
    expect(dispatched.status).toBe("DISPATCHED");
    expect(dispatched.version).toBe(4);
    expect(dispatched.ledgerEntryIds?.length).toBe(4);

    const { data: a1Prod1Dispatched } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", prod1Id)
      .single();
    expect(a1Prod1Dispatched).toEqual({ available_qty: 6, in_transit_qty: 0 });

    const { data: a1Prod2Dispatched } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", prod2Id)
      .single();
    expect(a1Prod2Dispatched).toEqual({ available_qty: 5, in_transit_qty: 0 });

    const { data: a2Prod1Dispatched } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA2Id)
      .eq("product_id", prod1Id)
      .single();
    expect(a2Prod1Dispatched).toEqual({ available_qty: 0, in_transit_qty: 4 });

    const { data: a2Prod2Dispatched } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA2Id)
      .eq("product_id", prod2Id)
      .single();
    expect(a2Prod2Dispatched).toEqual({ available_qty: 2, in_transit_qty: 3 });

    // Verify exact stock_ledger rows emitted during dispatch
    const { data: dispatchLedger } = await admin
      .from("stock_ledger")
      .select(
        "branch_id, product_id, available_delta, in_transit_delta, reason_code, source_type",
      )
      .eq("source_type", "TRANSFER")
      .eq("source_id", draft.transferId);
    expect(dispatchLedger?.length).toBe(4);
    expect(
      dispatchLedger?.find((r) => r.branch_id === branchA1Id && r.product_id === prod1Id),
    ).toEqual({
      branch_id: branchA1Id,
      product_id: prod1Id,
      available_delta: -4,
      in_transit_delta: 0,
      reason_code: "TRANSFER_OUT",
      source_type: "TRANSFER",
    });
    expect(
      dispatchLedger?.find((r) => r.branch_id === branchA2Id && r.product_id === prod1Id),
    ).toEqual({
      branch_id: branchA2Id,
      product_id: prod1Id,
      available_delta: 0,
      in_transit_delta: 4,
      reason_code: "IN_TRANSIT",
      source_type: "TRANSFER",
    });

    // In-transit stock at A2 is NOT sellable before receipt
    const { error: sellInTransitProd1Err } = await adminA.rpc("fn_record_sale", {
      p_branch_id: branchA2Id,
      p_items: [{ productId: prod1Id, quantity: 1 }],
      p_idempotency_key: `sell-transit-1-${runTag}`,
      p_notes: "Attempt to sell unreceived transfer stock",
    });
    expect(sellInTransitProd1Err?.code).toBe("P0001");
    expect(sellInTransitProd1Err?.message).toContain("INSUFFICIENT_STOCK");

    const { error: sellInTransitProd2Err } = await adminA.rpc("fn_record_sale", {
      p_branch_id: branchA2Id,
      p_items: [{ productId: prod2Id, quantity: 3 }],
      p_idempotency_key: `sell-transit-2-${runTag}`,
      p_notes: "Attempt to sell beyond available into in-transit",
    });
    expect(sellInTransitProd2Err?.code).toBe("P0001");
    expect(sellInTransitProd2Err?.message).toContain("INSUFFICIENT_STOCK");

    // Idempotent replay of dispatch returns identical payload; reusing key on different transfer fails IDEMPOTENCY_CONFLICT
    const { data: dispatchReplay, error: dispatchReplayErr } = await mgrA1.rpc(
      "fn_dispatch_transfer",
      {
        p_transfer_id: draft.transferId,
        p_idempotency_key: dispatchIdemKey,
      },
    );
    expect(dispatchReplayErr).toBeNull();
    expect(dispatchReplay).toEqual(dispatchedRaw);

    const { error: dispatchKeyConflictErr } = await adminA.rpc("fn_dispatch_transfer", {
      p_transfer_id: editorDraft.transferId,
      p_idempotency_key: dispatchIdemKey,
    });
    expect(dispatchKeyConflictErr?.code).toBe("P0001");
    expect(dispatchKeyConflictErr?.message).toContain("IDEMPOTENCY_CONFLICT");

    const { error: dispatchWrongStateErr } = await mgrA1.rpc("fn_dispatch_transfer", {
      p_transfer_id: draft.transferId,
      p_idempotency_key: `life-dispatch-wrongstate-${runTag}`,
    });
    expect(dispatchWrongStateErr?.code).toBe("P0001");
    expect(dispatchWrongStateErr?.message).toContain("INVALID_STATE");

    // 5. Receipt by destination branch_manager -> RECEIVED; in_transit drops to 0 and available increases
    const receiveIdemKey = `life-receive-${runTag}`;
    const { data: receivedRaw, error: receiveErr } = await mgrA2.rpc(
      "fn_receive_transfer",
      {
        p_transfer_id: draft.transferId,
        p_idempotency_key: receiveIdemKey,
      },
    );
    expect(receiveErr).toBeNull();
    const received = receivedRaw as unknown as TransferLifecycleResult;
    expect(received.status).toBe("RECEIVED");
    expect(received.version).toBe(5);
    expect(received.ledgerEntryIds?.length).toBe(2);

    const { data: a2Prod1Received } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA2Id)
      .eq("product_id", prod1Id)
      .single();
    expect(a2Prod1Received).toEqual({ available_qty: 4, in_transit_qty: 0 });

    const { data: a2Prod2Received } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA2Id)
      .eq("product_id", prod2Id)
      .single();
    expect(a2Prod2Received).toEqual({ available_qty: 5, in_transit_qty: 0 });

    const { data: receiveLedger } = await admin
      .from("stock_ledger")
      .select(
        "branch_id, product_id, available_delta, in_transit_delta, reason_code, source_type",
      )
      .eq("source_type", "TRANSFER")
      .eq("source_id", draft.transferId)
      .eq("reason_code", "TRANSFER_IN");
    expect(receiveLedger?.length).toBe(2);
    expect(receiveLedger?.find((r) => r.product_id === prod1Id)).toEqual({
      branch_id: branchA2Id,
      product_id: prod1Id,
      available_delta: 4,
      in_transit_delta: -4,
      reason_code: "TRANSFER_IN",
      source_type: "TRANSFER",
    });

    // Idempotent replay of receipt returns cached result; reusing key on different transfer fails IDEMPOTENCY_CONFLICT
    const { data: receiveReplay, error: receiveReplayErr } = await mgrA2.rpc(
      "fn_receive_transfer",
      {
        p_transfer_id: draft.transferId,
        p_idempotency_key: receiveIdemKey,
      },
    );
    expect(receiveReplayErr).toBeNull();
    expect(receiveReplay).toEqual(receivedRaw);

    const { error: receiveConflictErr } = await mgrA2.rpc("fn_receive_transfer", {
      p_transfer_id: editorDraft.transferId,
      p_idempotency_key: receiveIdemKey,
    });
    expect(receiveConflictErr?.code).toBe("P0001");
    expect(receiveConflictErr?.message).toContain("IDEMPOTENCY_CONFLICT");

    const { error: receiveWrongStateErr } = await mgrA2.rpc("fn_receive_transfer", {
      p_transfer_id: draft.transferId,
      p_idempotency_key: `life-recv-wrongstate-${runTag}`,
    });
    expect(receiveWrongStateErr?.code).toBe("P0001");
    expect(receiveWrongStateErr?.message).toContain("INVALID_STATE");

    // 6. Reconcile ALL branch_stock rows in orgAId against SUM(stock_ledger.available_delta) and SUM(in_transit_delta)
    const { data: stockRows } = await admin
      .from("branch_stock")
      .select("branch_id, product_id, available_qty, in_transit_qty")
      .eq("organization_id", orgAId);
    const { data: ledgerRows } = await admin
      .from("stock_ledger")
      .select("branch_id, product_id, available_delta, in_transit_delta")
      .eq("organization_id", orgAId);

    const ledgerTotals = new Map<string, { avail: number; transit: number }>();
    for (const row of ledgerRows ?? []) {
      const key = `${row.branch_id}:${row.product_id}`;
      const prev = ledgerTotals.get(key) ?? { avail: 0, transit: 0 };
      ledgerTotals.set(key, {
        avail: prev.avail + row.available_delta,
        transit: prev.transit + row.in_transit_delta,
      });
    }

    expect((stockRows ?? []).length).toBeGreaterThanOrEqual(4);
    for (const stockRow of stockRows ?? []) {
      const key = `${stockRow.branch_id}:${stockRow.product_id}`;
      const expected = ledgerTotals.get(key) ?? { avail: 0, transit: 0 };
      expect(stockRow.available_qty).toBe(expected.avail);
      expect(stockRow.in_transit_qty).toBe(expected.transit);
    }
  });

  it("guards concurrent dispatch & sale shortages, handles rejection/cancellation state rules, and validates 22023 payloads", async () => {
    const {
      orgAAdmin: adminA,
      orgAAdminPeer: adminAPeer,
      orgAProc: procA,
      orgAMgrA1: mgrA1,
      orgAMgrA2: mgrA2,
      orgASalesA1: salesA1,
    } = clients;

    const { productId: concProdId } = await createAndStockProduct({
      procClient: procA,
      stockClient: adminA,
      sku: `SKU-CONC-${runTag}`,
      name: "Concurrent Dispatch Probe",
      unitPriceMinor: 1800,
      stocks: [{ branchId: branchA1Id, qty: 6 }],
      idemPrefix: `conc-${runTag}`,
    });

    const { productId: raceProdId } = await createAndStockProduct({
      procClient: procA,
      stockClient: adminA,
      sku: `SKU-RACE-${runTag}`,
      name: "Sale vs Transfer Race Probe",
      unitPriceMinor: 2200,
      stocks: [{ branchId: branchA1Id, qty: 5 }],
      idemPrefix: `race-${runTag}`,
    });

    // 1. Two transfers each needing 4 of 6 available units both pass advisory approval,
    //    then competing dispatches award 1 and fail 1 with INSUFFICIENT_STOCK.
    const tA = (
      await mgrA1.rpc("fn_create_transfer", {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: concProdId, quantity: 4 }],
      })
    ).data as unknown as TransferLifecycleResult;
    const tB = (
      await mgrA1.rpc("fn_create_transfer", {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: concProdId, quantity: 4 }],
      })
    ).data as unknown as TransferLifecycleResult;

    expect(
      (await mgrA1.rpc("fn_submit_transfer", { p_transfer_id: tA.transferId })).error,
    ).toBeNull();
    expect(
      (await mgrA1.rpc("fn_submit_transfer", { p_transfer_id: tB.transferId })).error,
    ).toBeNull();

    expect(
      (
        await adminAPeer.rpc("fn_approve_transfer", {
          p_transfer_id: tA.transferId,
          p_decision: true,
          p_reason: "",
        })
      ).error,
    ).toBeNull();
    expect(
      (
        await adminAPeer.rpc("fn_approve_transfer", {
          p_transfer_id: tB.transferId,
          p_decision: true,
          p_reason: "",
        })
      ).error,
    ).toBeNull();

    const [dispA, dispB] = await Promise.all([
      mgrA1.rpc("fn_dispatch_transfer", {
        p_transfer_id: tA.transferId,
        p_idempotency_key: `conc-disp-a-${runTag}`,
      }),
      adminA.rpc("fn_dispatch_transfer", {
        p_transfer_id: tB.transferId,
        p_idempotency_key: `conc-disp-b-${runTag}`,
      }),
    ]);

    const dispSuccesses = [dispA, dispB].filter((r) => !r.error);
    const dispFailures = [dispA, dispB].filter((r) => Boolean(r.error));
    expect(dispSuccesses.length).toBe(1);
    expect(dispFailures.length).toBe(1);
    expect(dispFailures[0]?.error?.code).toBe("P0001");
    expect(dispFailures[0]?.error?.message).toContain("INSUFFICIENT_STOCK");

    const winnerTransferId = (
      dispSuccesses[0]?.data as unknown as TransferLifecycleResult
    ).transferId;
    const loserTransferId =
      winnerTransferId === tA.transferId ? tB.transferId : tA.transferId;

    const { data: a1ConcBal } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", concProdId)
      .single();
    expect(a1ConcBal).toEqual({ available_qty: 2, in_transit_qty: 0 });

    const { data: a2ConcBal } = await admin
      .from("branch_stock")
      .select("available_qty, in_transit_qty")
      .eq("branch_id", branchA2Id)
      .eq("product_id", concProdId)
      .single();
    expect(a2ConcBal).toEqual({ available_qty: 0, in_transit_qty: 4 });

    // Competing sale vs transfer dispatch on raceProdId (5 available, each needs 3)
    const tRace = (
      await mgrA1.rpc("fn_create_transfer", {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: raceProdId, quantity: 3 }],
      })
    ).data as unknown as TransferLifecycleResult;
    expect(
      (await mgrA1.rpc("fn_submit_transfer", { p_transfer_id: tRace.transferId })).error,
    ).toBeNull();
    expect(
      (
        await adminAPeer.rpc("fn_approve_transfer", {
          p_transfer_id: tRace.transferId,
          p_decision: true,
          p_reason: "",
        })
      ).error,
    ).toBeNull();

    const [raceDisp, raceSale] = await Promise.all([
      mgrA1.rpc("fn_dispatch_transfer", {
        p_transfer_id: tRace.transferId,
        p_idempotency_key: `race-disp-${runTag}`,
      }),
      salesA1.rpc("fn_record_sale", {
        p_branch_id: branchA1Id,
        p_items: [{ productId: raceProdId, quantity: 3 }],
        p_idempotency_key: `race-sale-${runTag}`,
        p_notes: "Competing POS sale",
      }),
    ]);

    const raceSuccesses = [raceDisp, raceSale].filter((r) => !r.error);
    const raceFailures = [raceDisp, raceSale].filter((r) => Boolean(r.error));
    expect(raceSuccesses.length).toBe(1);
    expect(raceFailures.length).toBe(1);
    expect(raceFailures[0]?.error?.code).toBe("P0001");
    expect(raceFailures[0]?.error?.message).toContain("INSUFFICIENT_STOCK");

    const { data: a1RaceBal } = await admin
      .from("branch_stock")
      .select("available_qty")
      .eq("branch_id", branchA1Id)
      .eq("product_id", raceProdId)
      .single();
    expect(a1RaceBal?.available_qty).toBe(2);

    // 2. Rejection without reason fails 22023; rejection with reason -> REJECTED and immutable afterwards
    const tRej = (
      await mgrA1.rpc("fn_create_transfer", {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: concProdId, quantity: 1 }],
      })
    ).data as unknown as TransferLifecycleResult;
    expect(
      (await mgrA1.rpc("fn_submit_transfer", { p_transfer_id: tRej.transferId })).error,
    ).toBeNull();

    const { error: rejEmptyReasonErr } = await adminAPeer.rpc("fn_approve_transfer", {
      p_transfer_id: tRej.transferId,
      p_decision: false,
      p_reason: "   ",
    });
    expect(rejEmptyReasonErr?.code).toBe("22023");

    const { data: rejectedRaw, error: rejErr } = await adminAPeer.rpc(
      "fn_approve_transfer",
      {
        p_transfer_id: tRej.transferId,
        p_decision: false,
        p_reason: "Source branch stock reserved for local demand",
      },
    );
    expect(rejErr).toBeNull();
    expect((rejectedRaw as unknown as TransferLifecycleResult).status).toBe("REJECTED");

    const { error: postRejApproveErr } = await adminAPeer.rpc("fn_approve_transfer", {
      p_transfer_id: tRej.transferId,
      p_decision: true,
      p_reason: "",
    });
    expect(postRejApproveErr?.code).toBe("P0001");
    expect(postRejApproveErr?.message).toContain("INVALID_STATE");

    const { error: postRejDispatchErr } = await adminA.rpc("fn_dispatch_transfer", {
      p_transfer_id: tRej.transferId,
      p_idempotency_key: `post-rej-disp-${runTag}`,
    });
    expect(postRejDispatchErr?.code).toBe("P0001");
    expect(postRejDispatchErr?.message).toContain("INVALID_STATE");

    // 3. Cancellation rules across REQUESTED, APPROVED, DISPATCHED, and RECEIVED
    const { error: cancelBlankReasonErr } = await adminA.rpc("fn_cancel_transfer", {
      p_transfer_id: loserTransferId,
      p_reason: "   ",
    });
    expect(cancelBlankReasonErr?.code).toBe("22023");

    // Cancel REQUESTED transfer
    const tCancelReq = (
      await mgrA1.rpc("fn_create_transfer", {
        p_source_branch_id: branchA1Id,
        p_destination_branch_id: branchA2Id,
        p_items: [{ productId: concProdId, quantity: 1 }],
      })
    ).data as unknown as TransferLifecycleResult;
    expect(
      (await mgrA1.rpc("fn_submit_transfer", { p_transfer_id: tCancelReq.transferId }))
        .error,
    ).toBeNull();
    const { data: cancelledReqRaw, error: cancelReqErr } = await adminA.rpc(
      "fn_cancel_transfer",
      {
        p_transfer_id: tCancelReq.transferId,
        p_reason: "Cancelled while requested",
      },
    );
    expect(cancelReqErr).toBeNull();
    expect((cancelledReqRaw as unknown as TransferLifecycleResult).status).toBe(
      "CANCELLED",
    );

    // Cancel APPROVED transfer (the loser of concurrent dispatch)
    const { data: cancelledAppRaw, error: cancelAppErr } = await adminA.rpc(
      "fn_cancel_transfer",
      {
        p_transfer_id: loserTransferId,
        p_reason: "Cancelled after stock shortage at dispatch",
      },
    );
    expect(cancelAppErr).toBeNull();
    expect((cancelledAppRaw as unknown as TransferLifecycleResult).status).toBe(
      "CANCELLED",
    );

    // Cannot cancel DISPATCHED transfer
    const { error: cancelDispatchedErr } = await adminA.rpc("fn_cancel_transfer", {
      p_transfer_id: winnerTransferId,
      p_reason: "Too late after dispatch",
    });
    expect(cancelDispatchedErr?.code).toBe("P0001");
    expect(cancelDispatchedErr?.message).toContain("INVALID_STATE");

    // Receive winnerTransferId -> RECEIVED, then verify cannot cancel RECEIVED
    expect(
      (
        await mgrA2.rpc("fn_receive_transfer", {
          p_transfer_id: winnerTransferId,
          p_idempotency_key: `conc-recv-win-${runTag}`,
        })
      ).error,
    ).toBeNull();

    const { error: cancelReceivedErr } = await adminA.rpc("fn_cancel_transfer", {
      p_transfer_id: winnerTransferId,
      p_reason: "Too late after receipt",
    });
    expect(cancelReceivedErr?.code).toBe("P0001");
    expect(cancelReceivedErr?.message).toContain("INVALID_STATE");

    // 4. 22023 Validation errors: same branch, overflow qty, fractional/zero qty, empty array, malformed UUID, short idempotency key
    const { error: sameBranchErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA1Id,
      p_items: [{ productId: concProdId, quantity: 1 }],
    });
    expect(sameBranchErr?.code).toBe("22023");

    const { error: emptyArrayErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [],
    });
    expect(emptyArrayErr?.code).toBe("22023");

    const { error: overflowQtyErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [{ productId: concProdId, quantity: "9999999999" }] as unknown as Json,
    });
    expect(overflowQtyErr?.code).toBe("22023");

    const { error: mergedOverflowErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [
        { productId: concProdId, quantity: 600_000_000 },
        { productId: concProdId, quantity: 500_000_000 },
      ],
    });
    expect(mergedOverflowErr?.code).toBe("22023");

    const { error: fractionalQtyErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [{ productId: concProdId, quantity: 1.5 }],
    });
    expect(fractionalQtyErr?.code).toBe("22023");

    const { error: zeroQtyErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [{ productId: concProdId, quantity: 0 }],
    });
    expect(zeroQtyErr?.code).toBe("22023");

    const { error: malformedUuidErr } = await mgrA1.rpc("fn_create_transfer", {
      p_source_branch_id: branchA1Id,
      p_destination_branch_id: branchA2Id,
      p_items: [{ productId: "not-a-uuid", quantity: 1 }],
    });
    expect(malformedUuidErr?.code).toBe("22023");

    const { error: shortIdemDispatchErr } = await mgrA1.rpc("fn_dispatch_transfer", {
      p_transfer_id: winnerTransferId,
      p_idempotency_key: "short",
    });
    expect(shortIdemDispatchErr?.code).toBe("22023");

    const { error: shortIdemReceiveErr } = await mgrA2.rpc("fn_receive_transfer", {
      p_transfer_id: winnerTransferId,
      p_idempotency_key: "short",
    });
    expect(shortIdemReceiveErr?.code).toBe("22023");

    // 5. Final balance-to-ledger reconciliation across all orgAId branch_stock rows
    const { data: finalStocks } = await admin
      .from("branch_stock")
      .select("branch_id, product_id, available_qty, in_transit_qty")
      .eq("organization_id", orgAId);
    const { data: finalLedgers } = await admin
      .from("stock_ledger")
      .select("branch_id, product_id, available_delta, in_transit_delta")
      .eq("organization_id", orgAId);

    const ledgerMap = new Map<string, { avail: number; transit: number }>();
    for (const entry of finalLedgers ?? []) {
      const key = `${entry.branch_id}:${entry.product_id}`;
      const prev = ledgerMap.get(key) ?? { avail: 0, transit: 0 };
      ledgerMap.set(key, {
        avail: prev.avail + entry.available_delta,
        transit: prev.transit + entry.in_transit_delta,
      });
    }

    for (const stock of finalStocks ?? []) {
      const key = `${stock.branch_id}:${stock.product_id}`;
      const expected = ledgerMap.get(key) ?? { avail: 0, transit: 0 };
      expect(stock.available_qty).toBe(expected.avail);
      expect(stock.in_transit_qty).toBe(expected.transit);
      expect(stock.available_qty).toBeGreaterThanOrEqual(0);
      expect(stock.in_transit_qty).toBeGreaterThanOrEqual(0);
    }
  });
});
