import { describe, expect, it } from "vitest";
import { resolveActiveBranchSelection } from "@/lib/auth/context";
import {
  assertAuthorizedScope,
  canAccessRoute,
  canManageOrganizationSettings,
  hasAuthorizedBranch,
  hasCapability,
} from "@/lib/auth/permissions";
import type { AuthorizedContext, BranchSummary } from "@/types/database";

const ORG_A_ID = "11111111-1111-4111-8111-111111111111";
const ORG_B_ID = "22222222-2222-4222-8222-222222222222";
const BR_1: BranchSummary = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
  organizationId: ORG_A_ID,
  code: "BR-NYC",
  name: "Manhattan Flagship",
  isActive: true,
};
const BR_2: BranchSummary = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
  organizationId: ORG_A_ID,
  code: "BR-BKN",
  name: "Brooklyn Warehouse",
  isActive: true,
};

function makeContext(overrides: Partial<AuthorizedContext> = {}): AuthorizedContext {
  return {
    user: {
      id: "99999999-9999-4999-8999-999999999999",
      email: "user@demo.enterprisepilot.test",
      fullName: "Demo User",
    },
    organization: {
      id: ORG_A_ID,
      name: "Demo Org A",
      slug: "demo-org-a",
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    },
    membershipId: "88888888-8888-4888-8888-888888888888",
    role: "org_admin",
    assignedBranchIds: [],
    eligibleBranches: [BR_1, BR_2],
    activeBranchId: "all",
    canSelectAllBranches: true,
    ...overrides,
  };
}

describe("Stage 05 permission matrix and scope guards", () => {
  it("enforces route visibility across all 5 roles per PERMISSIONS.md", () => {
    expect(canAccessRoute("org_admin", "/settings")).toBe(true);
    expect(canManageOrganizationSettings("org_admin")).toBe(true);

    for (const nonAdmin of [
      "branch_manager",
      "procurement_manager",
      "sales_staff",
      "read_only_analyst",
    ] as const) {
      expect(canManageOrganizationSettings(nonAdmin)).toBe(false);
    }

    // sales_staff is denied transfers, procurement, approvals, and audit activity
    expect(canAccessRoute("sales_staff", "/")).toBe(true);
    expect(canAccessRoute("sales_staff", "/inventory")).toBe(true);
    expect(canAccessRoute("sales_staff", "/sales")).toBe(true);
    expect(canAccessRoute("sales_staff", "/intelligence")).toBe(true);
    expect(canAccessRoute("sales_staff", "/settings")).toBe(true);
    expect(canAccessRoute("sales_staff", "/transfers")).toBe(false);
    expect(canAccessRoute("sales_staff", "/procurement")).toBe(false);
    expect(canAccessRoute("sales_staff", "/approvals")).toBe(false);
    expect(canAccessRoute("sales_staff", "/activity")).toBe(false);

    // read_only_analyst can inspect routes read-only without mutation capabilities
    expect(canAccessRoute("read_only_analyst", "/activity")).toBe(true);
    expect(canAccessRoute("read_only_analyst", "/approvals")).toBe(true);
    expect(hasCapability("read_only_analyst", "sales:mutate")).toBe(false);
    expect(hasCapability("read_only_analyst", "inventory:adjust")).toBe(false);
    expect(hasCapability("read_only_analyst", "ai:generate_proposals")).toBe(false);
  });

  it("restricts branch-scoped roles strictly to assigned active branches", () => {
    const salesContext = makeContext({
      role: "sales_staff",
      assignedBranchIds: [BR_1.id],
      eligibleBranches: [BR_1],
      activeBranchId: BR_1.id,
      canSelectAllBranches: false,
    });

    expect(hasAuthorizedBranch(salesContext, BR_1.id)).toBe(true);
    expect(hasAuthorizedBranch(salesContext, BR_2.id)).toBe(false);
    expect(hasAuthorizedBranch(salesContext, "all")).toBe(false);

    const branchCheck = assertAuthorizedScope(salesContext, {
      capability: "sales:mutate",
      branchId: BR_2.id,
    });
    expect(branchCheck).toEqual({
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to the requested branch.",
      },
    });
  });

  it("masks cross-organization scope mismatches as NOT_FOUND", () => {
    const adminContext = makeContext({ role: "org_admin" });
    const crossOrgCheck = assertAuthorizedScope(adminContext, {
      capability: "membership:manage",
      organizationId: ORG_B_ID,
    });
    expect(crossOrgCheck).toEqual({
      ok: false,
      error: {
        code: "NOT_FOUND",
        message: "Requested resource was not found.",
      },
    });
  });

  it("rejects stale cross-org or unauthorized active-branch cookies", () => {
    expect(
      resolveActiveBranchSelection({
        rawCookieValue: `${ORG_B_ID}:${BR_1.id}`,
        organizationId: ORG_A_ID,
        role: "org_admin",
        eligibleBranches: [BR_1, BR_2],
      }),
    ).toBe("all");

    expect(
      resolveActiveBranchSelection({
        rawCookieValue: `${ORG_A_ID}:all`,
        organizationId: ORG_A_ID,
        role: "sales_staff",
        eligibleBranches: [BR_1, BR_2],
      }),
    ).toBe(BR_1.id);

    expect(
      resolveActiveBranchSelection({
        rawCookieValue: `${ORG_A_ID}:${BR_2.id}`,
        organizationId: ORG_A_ID,
        role: "branch_manager",
        eligibleBranches: [BR_1],
      }),
    ).toBe(BR_1.id);

    expect(
      resolveActiveBranchSelection({
        rawCookieValue: `${ORG_A_ID}:${BR_2.id}`,
        organizationId: ORG_A_ID,
        role: "org_admin",
        eligibleBranches: [BR_1, BR_2],
      }),
    ).toBe(BR_2.id);
  });
});
