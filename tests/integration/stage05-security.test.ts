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
import type { Database, UserRole } from "@/types/database";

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

async function signInTestUser(
  email: string,
  password = TEST_PASSWORD,
): Promise<{ client: SupabaseClient<Database>; userId: string }> {
  const client = createAnonClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.user || !data.session) {
    throw new Error(`Failed signing in test user ${email}: ${error?.message}`);
  }
  return { client, userId: data.user.id };
}

describe("Stage 05 real PostgreSQL RLS, tenancy, branch scope, and RPC security", () => {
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
    orgAAdmin: `ep-admin-a-${runTag}@ep-test.enterprisepilot.test`,
    orgAPeerAdmin: `ep-admin2-a-${runTag}@ep-test.enterprisepilot.test`,
    orgAManager: `ep-mgr-a-${runTag}@ep-test.enterprisepilot.test`,
    orgAProc: `ep-proc-a-${runTag}@ep-test.enterprisepilot.test`,
    orgASales: `ep-sales-a-${runTag}@ep-test.enterprisepilot.test`,
    orgAAnalyst: `ep-analyst-a-${runTag}@ep-test.enterprisepilot.test`,
    orgBAdmin: `ep-admin-b-${runTag}@ep-test.enterprisepilot.test`,
    unprovisioned: `ep-unprov-${runTag}@ep-test.enterprisepilot.test`,
  };

  const userIds: Record<keyof typeof emails, string> = {
    orgAAdmin: "",
    orgAPeerAdmin: "",
    orgAManager: "",
    orgAProc: "",
    orgASales: "",
    orgAAnalyst: "",
    orgBAdmin: "",
    unprovisioned: "",
  };

  let adminMembershipAId = "";
  let salesMembershipAId = "";
  let branchA1AuditId = "";
  let branchA2AuditId = "";
  let orgWideAuditId = "";
  let orgBAuditId = "";

  beforeAll(async () => {
    const orgA = await ensureOrganization(admin, {
      name: `Test Isolation Org A (${runTag})`,
      slug: `ep-test-${runTag}-org-a`,
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    });
    orgAId = orgA.organization.id;
    createdOrgIds.push(orgAId);

    const orgB = await ensureOrganization(admin, {
      name: `Test Isolation Org B (${runTag})`,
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
        name: "Test Branch A1",
      })
    ).branch.id;
    branchA2Id = (
      await ensureBranch(admin, {
        organizationId: orgAId,
        code: `A2-${runTag}`,
        name: "Test Branch A2",
      })
    ).branch.id;
    branchB1Id = (
      await ensureBranch(admin, {
        organizationId: orgBId,
        code: `B1-${runTag}`,
        name: "Test Branch B1",
      })
    ).branch.id;

    const specs: Array<{
      key: keyof typeof emails;
      role?: UserRole;
      orgId?: string;
      branches?: string[];
    }> = [
      { key: "orgAAdmin", role: "org_admin", orgId: orgAId, branches: [] },
      { key: "orgAPeerAdmin", role: "org_admin", orgId: orgAId, branches: [] },
      {
        key: "orgAManager",
        role: "branch_manager",
        orgId: orgAId,
        branches: [branchA1Id],
      },
      { key: "orgAProc", role: "procurement_manager", orgId: orgAId, branches: [] },
      { key: "orgASales", role: "sales_staff", orgId: orgAId, branches: [branchA1Id] },
      { key: "orgAAnalyst", role: "read_only_analyst", orgId: orgAId, branches: [] },
      { key: "orgBAdmin", role: "org_admin", orgId: orgBId, branches: [] },
      { key: "unprovisioned" },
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

      if (spec.role && spec.orgId) {
        const { membership } = await ensureMembershipWithBranches(admin, {
          organizationId: spec.orgId,
          userId: user.id,
          role: spec.role,
          branchIds: spec.branches ?? [],
          isActive: true,
        });
        if (spec.key === "orgAAdmin") adminMembershipAId = membership.id;
        if (spec.key === "orgASales") salesMembershipAId = membership.id;
      }
    }

    const { data: a1Audit, error: a1Err } = await admin
      .from("audit_logs")
      .insert({
        organization_id: orgAId,
        branch_id: branchA1Id,
        actor_id: userIds.orgAAdmin,
        actor_role: "org_admin",
        entity_type: "branch",
        entity_id: branchA1Id,
        action: "test.branch_a1_event",
      })
      .select("id")
      .single();
    if (a1Err) throw a1Err;
    branchA1AuditId = a1Audit.id;

    const { data: a2Audit, error: a2Err } = await admin
      .from("audit_logs")
      .insert({
        organization_id: orgAId,
        branch_id: branchA2Id,
        actor_id: userIds.orgAAdmin,
        actor_role: "org_admin",
        entity_type: "product",
        entity_id: branchA2Id,
        action: "test.branch_a2_procurement_visible",
      })
      .select("id")
      .single();
    if (a2Err) throw a2Err;
    branchA2AuditId = a2Audit.id;

    const { data: orgAudit, error: orgAuditErr } = await admin
      .from("audit_logs")
      .insert({
        organization_id: orgAId,
        branch_id: null,
        actor_id: userIds.orgAAdmin,
        actor_role: "org_admin",
        entity_type: "membership",
        entity_id: adminMembershipAId,
        action: "test.org_wide_membership_event",
      })
      .select("id")
      .single();
    if (orgAuditErr) throw orgAuditErr;
    orgWideAuditId = orgAudit.id;

    const { data: bAudit, error: bErr } = await admin
      .from("audit_logs")
      .insert({
        organization_id: orgBId,
        branch_id: branchB1Id,
        actor_id: userIds.orgBAdmin,
        actor_role: "org_admin",
        entity_type: "branch",
        entity_id: branchB1Id,
        action: "test.org_b_event",
      })
      .select("id")
      .single();
    if (bErr) throw bErr;
    orgBAuditId = bAudit.id;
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
          await tx`ALTER TABLE public.audit_logs DISABLE TRIGGER trg_audit_logs_immutable`;
          await tx`
            DELETE FROM public.audit_logs
            WHERE organization_id = ANY(${createdOrgIds}::uuid[])
          `;
          await tx`ALTER TABLE public.audit_logs ENABLE TRIGGER trg_audit_logs_immutable`;
          await tx`
            DELETE FROM public.member_branch_assignments
            WHERE organization_id = ANY(${createdOrgIds}::uuid[])
          `;
          await tx`
            DELETE FROM public.organization_memberships
            WHERE organization_id = ANY(${createdOrgIds}::uuid[])
          `;
          await tx`
            DELETE FROM public.branches
            WHERE organization_id = ANY(${createdOrgIds}::uuid[])
          `;
          await tx`
            DELETE FROM public.organizations
            WHERE id = ANY(${createdOrgIds}::uuid[])
          `;
        });
      }
    } finally {
      await sql.end({ timeout: 5 });
    }

    const deleteErrors: string[] = [];
    for (const userId of createdUserIds) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) {
        deleteErrors.push(`${userId}: ${error.message}`);
      }
    }
    if (deleteErrors.length > 0) {
      throw new Error(`Disposable auth user cleanup failed: ${deleteErrors.join("; ")}`);
    }
  });

  it("blocks Organization A from reading or mutating Organization B and rejects cross-tenant FKs", async () => {
    const { client: clientA } = await signInTestUser(emails.orgAAdmin);

    // Positive controls for Org A admin
    const { data: orgs, error: orgsErr } = await clientA
      .from("organizations")
      .select("id");
    expect(orgsErr).toBeNull();
    expect(orgs?.map((o) => o.id)).toEqual([orgAId]);

    const { data: orgABranches } = await clientA.from("branches").select("id");
    expect(orgABranches?.map((b) => b.id).sort()).toEqual(
      [branchA1Id, branchA2Id].sort(),
    );

    const { data: orgAMemberships } = await clientA
      .from("organization_memberships")
      .select("organization_id");
    expect(orgAMemberships?.length).toBe(6);
    expect(orgAMemberships?.every((m) => m.organization_id === orgAId)).toBe(true);

    // Cross-org read isolation
    const { data: foreignBranch } = await clientA
      .from("branches")
      .select("id")
      .eq("id", branchB1Id);
    expect(foreignBranch).toEqual([]);

    const { data: foreignProfile } = await clientA
      .from("user_profiles")
      .select("id")
      .eq("id", userIds.orgBAdmin);
    expect(foreignProfile).toEqual([]);

    const { data: foreignAudits } = await clientA
      .from("audit_logs")
      .select("id")
      .eq("id", orgBAuditId);
    expect(foreignAudits).toEqual([]);

    // Cross-org RPC attempts fail with NOT_FOUND without existence disclosure
    const { error: crossOrgManageErr } = await clientA.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgBAdmin,
      p_role: "sales_staff",
      p_branch_ids: [branchA1Id],
      p_is_active: true,
    });
    expect(crossOrgManageErr?.code).toBe("P0002");

    const { error: crossOrgBranchAssignErr } = await clientA.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgASales,
      p_role: "sales_staff",
      p_branch_ids: [branchB1Id],
      p_is_active: true,
    });
    expect(crossOrgBranchAssignErr?.code).toBe("P0002");

    const { error: crossOrgBranchErr } = await clientA.rpc("fn_upsert_branch", {
      p_branch_id: branchB1Id,
      p_code: "HIJACK",
      p_name: "Hijack Attempt",
      p_is_active: true,
    });
    expect(crossOrgBranchErr?.code).toBe("P0002");

    // Composite tenant FK rejects cross-org links even under service_role
    const { error: crossFkErr } = await admin.from("member_branch_assignments").insert({
      organization_id: orgAId,
      membership_id: salesMembershipAId,
      branch_id: branchB1Id,
    });
    expect(crossFkErr).toBeTruthy();

    const { error: crossAuditFkErr } = await admin.from("audit_logs").insert({
      organization_id: orgAId,
      branch_id: branchB1Id,
      actor_id: userIds.orgAAdmin,
      actor_role: "org_admin",
      entity_type: "branch",
      entity_id: branchB1Id,
      action: "test.cross_fk_attempt",
    });
    expect(crossAuditFkErr).toBeTruthy();
  });

  it("enforces branch scope, role-scoped audit visibility, and authorized RPC mutations", async () => {
    const { client: salesClient } = await signInTestUser(emails.orgASales);
    const { data: salesBranches } = await salesClient.from("branches").select("id");
    expect(salesBranches?.map((b) => b.id)).toEqual([branchA1Id]);

    // Positive control: active user can update own full_name
    const { error: profileUpdateErr } = await salesClient
      .from("user_profiles")
      .update({ full_name: `Updated Sales ${runTag}` })
      .eq("id", userIds.orgASales);
    expect(profileUpdateErr).toBeNull();

    // Negative control: user_profiles email cannot be modified via column grant
    const { error: emailUpdateErr } = await salesClient
      .from("user_profiles")
      .update({ email: "spoof@evil.test" })
      .eq("id", userIds.orgASales);
    expect(emailUpdateErr).toBeTruthy();

    // sales_staff cannot read audit logs or other members' memberships
    const { data: salesAudits } = await salesClient.from("audit_logs").select("id");
    expect(salesAudits).toEqual([]);
    const { data: salesVisibleMemberships } = await salesClient
      .from("organization_memberships")
      .select("user_id");
    expect(salesVisibleMemberships?.map((m) => m.user_id)).toEqual([userIds.orgASales]);

    // branch_manager sees A1 audit log and sibling active branch metadata, NOT A2 or org-wide audit logs
    const { client: mgrClient } = await signInTestUser(emails.orgAManager);
    const { data: mgrBranches } = await mgrClient.from("branches").select("id");
    expect(mgrBranches?.map((b) => b.id).sort()).toEqual([branchA1Id, branchA2Id].sort());

    const { data: mgrAudits } = await mgrClient.from("audit_logs").select("id");
    const mgrAuditIds = (mgrAudits ?? []).map((a) => a.id);
    expect(mgrAuditIds).toContain(branchA1AuditId);
    expect(mgrAuditIds).not.toContain(branchA2AuditId);
    expect(mgrAuditIds).not.toContain(orgWideAuditId);

    // procurement_manager sees product/inventory/procurement audits only
    const { client: procClient } = await signInTestUser(emails.orgAProc);
    const { data: procAudits } = await procClient.from("audit_logs").select("id");
    const procAuditIds = (procAudits ?? []).map((a) => a.id);
    expect(procAuditIds).toContain(branchA2AuditId);
    expect(procAuditIds).not.toContain(branchA1AuditId);
    expect(procAuditIds).not.toContain(orgWideAuditId);

    // read_only_analyst and org_admin see all Org A audit logs
    const { client: analystClient } = await signInTestUser(emails.orgAAnalyst);
    const { data: analystAudits } = await analystClient.from("audit_logs").select("id");
    const analystIds = (analystAudits ?? []).map((a) => a.id);
    expect(analystIds).toContain(branchA1AuditId);
    expect(analystIds).toContain(branchA2AuditId);
    expect(analystIds).toContain(orgWideAuditId);

    // Positive control: Org A admin creates and updates a branch via fn_upsert_branch
    const { client: adminClient } = await signInTestUser(emails.orgAAdmin);
    const { data: createdBranchResult, error: createBranchErr } = await adminClient.rpc(
      "fn_upsert_branch",
      {
        p_branch_id: null,
        p_code: `A3-${runTag}`,
        p_name: "Test Branch A3",
        p_is_active: true,
      },
    );
    expect(createBranchErr).toBeNull();
    const createdBranch = createdBranchResult as {
      branchId: string;
      code: string;
      isActive: boolean;
    };
    expect(createdBranch.code).toBe(`A3-${runTag}`);
    expect(createdBranch.isActive).toBe(true);

    // Deactivate A3 branch and verify inactive branch cannot be assigned
    const { error: deactivateBranchErr } = await adminClient.rpc("fn_upsert_branch", {
      p_branch_id: createdBranch.branchId,
      p_code: `A3-${runTag}`,
      p_name: "Test Branch A3 Inactive",
      p_is_active: false,
    });
    expect(deactivateBranchErr).toBeNull();

    const { error: assignInactiveErr } = await adminClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgASales,
      p_role: "sales_staff",
      p_branch_ids: [createdBranch.branchId],
      p_is_active: true,
    });
    expect(assignInactiveErr).toBeTruthy();

    // Positive control: Org A admin reassigns sales_staff from A1 -> A2; takes effect immediately
    const { data: reassignResult, error: reassignErr } = await adminClient.rpc(
      "fn_manage_membership",
      {
        p_target_user_id: userIds.orgASales,
        p_role: "sales_staff",
        p_branch_ids: [branchA2Id],
        p_is_active: true,
      },
    );
    expect(reassignErr).toBeNull();
    expect(reassignResult).toMatchObject({
      organizationId: orgAId,
      targetUserId: userIds.orgASales,
      role: "sales_staff",
      isActive: true,
      branchIds: [branchA2Id],
    });

    const { data: updatedSalesBranches } = await salesClient
      .from("branches")
      .select("id");
    expect(updatedSalesBranches?.map((b) => b.id)).toEqual([branchA2Id]);

    // Verify org_admin observes atomic audit entries for both branch and membership RPCs
    const { data: adminAudits } = await adminClient
      .from("audit_logs")
      .select("action, entity_id");
    expect(adminAudits?.some((a) => a.action === "branch.created")).toBe(true);
    expect(adminAudits?.some((a) => a.action === "branch.updated")).toBe(true);
    expect(
      adminAudits?.some(
        (a) => a.action === "membership.updated" && a.entity_id === salesMembershipAId,
      ),
    ).toBe(true);
  });

  it("prevents anon/unprovisioned access, escalation, direct writes, audit tampering, and last-admin removal", async () => {
    const anon = createAnonClient();
    for (const table of [
      "organizations",
      "branches",
      "user_profiles",
      "organization_memberships",
      "member_branch_assignments",
      "audit_logs",
    ] as const) {
      const { error } = await anon.from(table).select("*");
      expect(error, `anon SELECT on ${table} must fail`).toBeTruthy();
    }

    const { error: anonMembershipRpcErr } = await anon.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgASales,
      p_role: "org_admin",
      p_branch_ids: [],
      p_is_active: true,
    });
    expect(anonMembershipRpcErr).toBeTruthy();

    const { error: anonBranchRpcErr } = await anon.rpc("fn_upsert_branch", {
      p_branch_id: null,
      p_code: "ANON",
      p_name: "Anon Attempt",
      p_is_active: true,
    });
    expect(anonBranchRpcErr).toBeTruthy();

    // Unprovisioned user sees zero workspace rows
    const { client: unprovClient } = await signInTestUser(emails.unprovisioned);
    const { data: unprovOrgs } = await unprovClient.from("organizations").select("id");
    expect(unprovOrgs).toEqual([]);

    // Non-admin cannot escalate role or create branches via RPC
    const { client: mgrClient } = await signInTestUser(emails.orgAManager);
    const { error: escalateErr } = await mgrClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgAManager,
      p_role: "org_admin",
      p_branch_ids: [],
      p_is_active: true,
    });
    expect(escalateErr?.code).toBe("42501");

    const { error: mgrBranchWriteErr } = await mgrClient.rpc("fn_upsert_branch", {
      p_branch_id: null,
      p_code: "ROGUE",
      p_name: "Rogue Branch",
      p_is_active: true,
    });
    expect(mgrBranchWriteErr?.code).toBe("42501");

    // Direct REST writes fail at PostgreSQL table privileges even for org_admin
    const { client: adminClient } = await signInTestUser(emails.orgAAdmin);
    const { error: directInsertBranchErr } = await adminClient.from("branches").insert({
      organization_id: orgAId,
      code: "DIRECT",
      name: "Direct Bypass",
    });
    expect(directInsertBranchErr?.code).toBe("42501");

    const { error: directUpdateOrgErr } = await adminClient
      .from("organizations")
      .update({ name: "Tampered" })
      .eq("id", orgAId);
    expect(directUpdateOrgErr?.code).toBe("42501");

    const { error: directUpdateMembershipErr } = await adminClient
      .from("organization_memberships")
      .update({ role: "org_admin" })
      .eq("id", salesMembershipAId);
    expect(directUpdateMembershipErr?.code).toBe("42501");

    const { error: directInsertAuditErr } = await adminClient.from("audit_logs").insert({
      organization_id: orgAId,
      actor_id: userIds.orgAAdmin,
      actor_role: "org_admin",
      entity_type: "branch",
      entity_id: branchA1Id,
      action: "forged.audit",
    });
    expect(directInsertAuditErr?.code).toBe("42501");

    const { error: auditDeleteErr } = await adminClient
      .from("audit_logs")
      .delete()
      .eq("id", branchA1AuditId);
    expect(auditDeleteErr?.code).toBe("42501");

    const { error: auditUpdateErr } = await adminClient
      .from("audit_logs")
      .update({ action: "tampered" })
      .eq("id", branchA1AuditId);
    expect(auditUpdateErr?.code).toBe("42501");

    // Defensive trigger blocks audit_logs UPDATE/DELETE even under service_role
    const { error: svcAuditUpdateErr } = await admin
      .from("audit_logs")
      .update({ action: "tampered" })
      .eq("id", branchA1AuditId);
    expect(svcAuditUpdateErr).toBeTruthy();

    const { error: svcAuditDeleteErr } = await admin
      .from("audit_logs")
      .delete()
      .eq("id", branchA1AuditId);
    expect(svcAuditDeleteErr).toBeTruthy();

    // Positive control (2-admin org): demoting peer admin succeeds while 1 admin remains
    const { error: demotePeerErr } = await adminClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgAPeerAdmin,
      p_role: "read_only_analyst",
      p_branch_ids: [],
      p_is_active: true,
    });
    expect(demotePeerErr).toBeNull();

    // Last-admin protection: sole remaining active org_admin cannot demote or deactivate self
    const { error: lastAdminDemoteErr } = await adminClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgAAdmin,
      p_role: "read_only_analyst",
      p_branch_ids: [],
      p_is_active: true,
    });
    expect(lastAdminDemoteErr?.code).toBe("P0001");

    const { error: lastAdminDeactivateErr } = await adminClient.rpc(
      "fn_manage_membership",
      {
        p_target_user_id: userIds.orgAAdmin,
        p_role: "org_admin",
        p_branch_ids: [],
        p_is_active: false,
      },
    );
    expect(lastAdminDeactivateErr?.code).toBe("P0001");

    // NULL role guard against SQL 3-valued logic
    const { error: nullRoleErr } = await adminClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgASales,
      p_role: null as unknown as UserRole,
      p_branch_ids: [branchA1Id],
      p_is_active: true,
    });
    expect(nullRoleErr?.code).toBe("22023");

    const { data: adminCheck } = await adminClient
      .from("organization_memberships")
      .select("role, is_active")
      .eq("id", adminMembershipAId)
      .single();
    expect(adminCheck).toEqual({ role: "org_admin", is_active: true });
  });

  it("revokes access immediately on mid-session deactivation and rejects invalid JWT sessions", async () => {
    const { client: adminClient } = await signInTestUser(emails.orgAAdmin);
    const { client: procClient } = await signInTestUser(emails.orgAProc);

    const { data: beforeOrgs } = await procClient.from("organizations").select("id");
    expect(beforeOrgs?.map((o) => o.id)).toEqual([orgAId]);

    // Deactivate procurement_manager while procClient holds an active JWT
    const { error: deactivateErr } = await adminClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgAProc,
      p_role: "procurement_manager",
      p_branch_ids: [],
      p_is_active: false,
    });
    expect(deactivateErr).toBeNull();

    // Immediate revocation on subsequent queries without waiting for token expiry
    const { data: afterOrgs } = await procClient.from("organizations").select("id");
    expect(afterOrgs).toEqual([]);
    const { data: afterBranches } = await procClient.from("branches").select("id");
    expect(afterBranches).toEqual([]);
    const { data: afterAudits } = await procClient.from("audit_logs").select("id");
    expect(afterAudits).toEqual([]);

    // Also promote peer admin back, then deactivate them mid-session and confirm RPC rejection
    await adminClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgAPeerAdmin,
      p_role: "org_admin",
      p_branch_ids: [],
      p_is_active: true,
    });
    const { client: peerAdminClient } = await signInTestUser(emails.orgAPeerAdmin);
    await adminClient.rpc("fn_manage_membership", {
      p_target_user_id: userIds.orgAPeerAdmin,
      p_role: "org_admin",
      p_branch_ids: [],
      p_is_active: false,
    });
    const { error: revokedAdminRpcErr } = await peerAdminClient.rpc("fn_upsert_branch", {
      p_branch_id: null,
      p_code: "REVOKED",
      p_name: "Revoked Admin",
      p_is_active: true,
    });
    expect(revokedAdminRpcErr?.code).toBe("42501");

    // Invalid/tampered JWT fails RPC authentication
    const bogusClient = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLIC_KEY, {
      global: {
        headers: { Authorization: "Bearer invalid.jwt.token" },
      },
      auth: { autoRefreshToken: false, persistSession: false },
    });
    const { error: bogusErr } = await bogusClient.rpc("fn_upsert_branch", {
      p_branch_id: null,
      p_code: "BOGUS",
      p_name: "Bogus",
      p_is_active: true,
    });
    expect(bogusErr).toBeTruthy();
  });
});
