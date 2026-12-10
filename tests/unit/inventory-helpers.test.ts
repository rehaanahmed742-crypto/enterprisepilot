import { describe, expect, it } from "vitest";
import { adjustStockAction, upsertProductAction } from "@/app/actions/inventory";
import { deriveDeterministicUuid } from "@/lib/idempotency";
import { formatMinorDecimal, parseMajorToMinor } from "@/lib/money";
import { resolveScopedBranchIds, sanitizeSearchPattern } from "@/lib/services/inventory";
import type { AuthorizedContext } from "@/types/database";

function makeContext(overrides: Partial<AuthorizedContext> = {}): AuthorizedContext {
  return {
    user: { id: "u-1", email: "user@example.test", fullName: "Test User" },
    organization: {
      id: "org-1",
      name: "Org One",
      slug: "org-one",
      currencyCode: "USD",
      currencyMinorUnits: 2,
      timezone: "America/New_York",
    },
    membershipId: "mem-1",
    role: "org_admin",
    assignedBranchIds: [],
    eligibleBranches: [
      {
        id: "br-1",
        organizationId: "org-1",
        code: "BR-1",
        name: "Branch 1",
        isActive: true,
      },
      {
        id: "br-2",
        organizationId: "org-1",
        code: "BR-2",
        name: "Branch 2",
        isActive: true,
      },
      {
        id: "br-3",
        organizationId: "org-1",
        code: "BR-3",
        name: "Inactive",
        isActive: false,
      },
    ],
    activeBranchId: "all",
    canSelectAllBranches: true,
    ...overrides,
  };
}

describe("inventory & money helper functions", () => {
  it("converts decimal currency strings to minor units without float error", () => {
    expect(parseMajorToMinor("19.99", 2)).toBe(1999);
    expect(parseMajorToMinor("19.9", 2)).toBe(1990);
    expect(parseMajorToMinor("25", 2)).toBe(2500);
    expect(parseMajorToMinor("0.00", 2)).toBe(0);
    expect(parseMajorToMinor("1000", 0)).toBe(1000);
    expect(parseMajorToMinor("12.345", 2)).toBeNull();
    expect(parseMajorToMinor("-5.00", 2)).toBeNull();
    expect(parseMajorToMinor("abc", 2)).toBeNull();
    expect(formatMinorDecimal(1999, 2)).toBe("19.99");
    expect(formatMinorDecimal(1000, 0)).toBe("1000");
  });

  it("sanitizes ilike search inputs safely", () => {
    expect(sanitizeSearchPattern("  %SKU_001, test\\ ")).toBe("SKU001 test");
  });

  it("resolves authorized branch scope for org-wide vs branch-scoped roles", () => {
    const adminAll = makeContext();
    expect(resolveScopedBranchIds(adminAll)).toEqual(["br-1", "br-2"]);
    expect(resolveScopedBranchIds(adminAll, "br-2")).toEqual(["br-2"]);
    expect(resolveScopedBranchIds(adminAll, "br-3")).toEqual([]);

    const manager = makeContext({
      role: "branch_manager",
      assignedBranchIds: ["br-1"],
      activeBranchId: "br-1",
      canSelectAllBranches: false,
      eligibleBranches: [
        {
          id: "br-1",
          organizationId: "org-1",
          code: "BR-1",
          name: "Branch 1",
          isActive: true,
        },
      ],
    });
    expect(resolveScopedBranchIds(manager)).toEqual(["br-1"]);
    expect(resolveScopedBranchIds(manager, "br-2")).toEqual([]);
  });

  it("validates inventory server action payloads before database calls", async () => {
    const badPrice = await upsertProductAction({
      sku: "VALID-SKU",
      name: "Test",
      unitPriceMinor: -10,
      reorderThreshold: 2,
      isActive: true,
    });
    expect(badPrice.ok).toBe(false);
    if (!badPrice.ok) expect(badPrice.error.code).toBe("VALIDATION_ERROR");

    const blankNotes = await adjustStockAction({
      branchId: "00000000-0000-4000-8000-000000000001",
      productId: "00000000-0000-4000-8000-000000000002",
      availableDelta: -2,
      reasonCode: "DAMAGE_WRITE_OFF",
      idempotencyKey: "12345678",
      notes: "   ",
    });
    expect(blankNotes.ok).toBe(false);
    if (!blankNotes.ok) expect(blankNotes.error.code).toBe("VALIDATION_ERROR");

    const positiveDamage = await adjustStockAction({
      branchId: "00000000-0000-4000-8000-000000000001",
      productId: "00000000-0000-4000-8000-000000000002",
      availableDelta: 3,
      reasonCode: "DAMAGE_WRITE_OFF",
      idempotencyKey: "12345678",
      notes: "Should reject positive delta on damage",
    });
    expect(positiveDamage.ok).toBe(false);
    if (!positiveDamage.ok) expect(positiveDamage.error.code).toBe("VALIDATION_ERROR");
  });

  it("derives stable RFC-4122 UUIDs for idempotent retry inputs", () => {
    const a = deriveDeterministicUuid([
      "stock_movement",
      "org1",
      "br1",
      "prod1",
      "INITIAL_LOAD",
      "idem-1",
    ]);
    const b = deriveDeterministicUuid([
      "stock_movement",
      "org1",
      "br1",
      "prod1",
      "INITIAL_LOAD",
      "idem-1",
    ]);
    const c = deriveDeterministicUuid([
      "stock_movement",
      "org1",
      "br1",
      "prod1",
      "INITIAL_LOAD",
      "idem-2",
    ]);
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});
