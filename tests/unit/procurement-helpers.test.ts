import { describe, expect, it } from "vitest";
import {
  evaluatePurchaseOrderPermissions,
  normalizePurchaseOrderLines,
  type PurchaseOrderPermissions,
} from "@/lib/services/procurement";
import {
  PURCHASE_ORDER_STATUSES,
  type PurchaseOrderStatus,
  type UserRole,
} from "@/types/database";

const PRODUCT_A_ID = "00000000-0000-4000-8000-000000000011";
const PRODUCT_B_ID = "00000000-0000-4000-8000-000000000012";
const PRODUCT_C_ID = "00000000-0000-4000-8000-000000000013";

const DEST_BRANCH_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_BRANCH_ID = "00000000-0000-4000-8000-000000000002";

const ACTOR_ID = "00000000-0000-4000-8000-000000000101";
const OTHER_USER_ID = "00000000-0000-4000-8000-000000000102";

const ALL_FALSE_PERMS: PurchaseOrderPermissions = {
  canSubmit: false,
  canApprove: false,
  canReject: false,
  approveBlockedBySelfApproval: false,
  canCancel: false,
  canReceive: false,
};

function makePerms(
  overrides: Partial<PurchaseOrderPermissions> = {},
): PurchaseOrderPermissions {
  return { ...ALL_FALSE_PERMS, ...overrides };
}

function evalFor(params: {
  role: UserRole;
  status: PurchaseOrderStatus;
  userId?: string;
  assignedBranchIds?: string[];
  destinationBranchId?: string;
  createdBy?: string;
  lastEditedBy?: string | null;
  approvedBy?: string | null;
}): PurchaseOrderPermissions {
  return evaluatePurchaseOrderPermissions({
    role: params.role,
    userId: params.userId ?? ACTOR_ID,
    assignedBranchIds: params.assignedBranchIds ?? [],
    status: params.status,
    destinationBranchId: params.destinationBranchId ?? DEST_BRANCH_ID,
    createdBy: params.createdBy ?? OTHER_USER_ID,
    lastEditedBy: params.lastEditedBy ?? null,
    approvedBy: params.approvedBy ?? null,
  });
}

describe("Stage 09 procurement helper functions", () => {
  describe("normalizePurchaseOrderLines", () => {
    it("merges duplicate SKU lines and sorts output deterministically by productId", () => {
      const result = normalizePurchaseOrderLines([
        { productId: PRODUCT_B_ID, quantity: 2, unitCostMinor: 500 },
        { productId: PRODUCT_A_ID, quantity: 1, unitCostMinor: 100 },
        { productId: PRODUCT_B_ID, quantity: 3, unitCostMinor: 500 },
      ]);

      expect(result).toEqual({
        ok: true,
        items: [
          { productId: PRODUCT_A_ID, quantity: 1, unitCostMinor: 100 },
          { productId: PRODUCT_B_ID, quantity: 5, unitCostMinor: 500 },
        ],
      });
    });

    it("accepts boundary quantities and costs, including a merged 1,000,000,000 quantity", () => {
      expect(
        normalizePurchaseOrderLines([
          { productId: PRODUCT_A_ID, quantity: 600_000_000, unitCostMinor: 0 },
          { productId: PRODUCT_A_ID, quantity: 400_000_000, unitCostMinor: 0 },
        ]),
      ).toEqual({
        ok: true,
        items: [
          {
            productId: PRODUCT_A_ID,
            quantity: 1_000_000_000,
            unitCostMinor: 0,
          },
        ],
      });

      expect(
        normalizePurchaseOrderLines([
          {
            productId: PRODUCT_B_ID,
            quantity: 1,
            unitCostMinor: Number.MAX_SAFE_INTEGER,
          },
        ]),
      ).toEqual({
        ok: true,
        items: [
          {
            productId: PRODUCT_B_ID,
            quantity: 1,
            unitCostMinor: Number.MAX_SAFE_INTEGER,
          },
        ],
      });
    });

    it("rejects empty input, more than 200 lines, and missing productIds", () => {
      expect(normalizePurchaseOrderLines([]).ok).toBe(false);

      const tooMany = normalizePurchaseOrderLines(
        Array.from({ length: 201 }, (_, idx) => ({
          productId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
          quantity: 1,
          unitCostMinor: 100,
        })),
      );
      expect(tooMany.ok).toBe(false);

      expect(
        normalizePurchaseOrderLines([{ productId: "", quantity: 1, unitCostMinor: 100 }])
          .ok,
      ).toBe(false);
    });

    it("rejects invalid quantities and unit costs", () => {
      for (const badQty of [
        0,
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        1_000_000_001,
      ]) {
        const res = normalizePurchaseOrderLines([
          { productId: PRODUCT_A_ID, quantity: badQty, unitCostMinor: 100 },
        ]);
        expect(res.ok, `quantity ${String(badQty)} must be rejected`).toBe(false);
      }

      for (const badCost of [
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.MAX_SAFE_INTEGER + 1,
      ]) {
        const res = normalizePurchaseOrderLines([
          { productId: PRODUCT_A_ID, quantity: 1, unitCostMinor: badCost },
        ]);
        expect(res.ok, `unit cost ${String(badCost)} must be rejected`).toBe(false);
      }

      const mergedOverflow = normalizePurchaseOrderLines([
        { productId: PRODUCT_A_ID, quantity: 600_000_000, unitCostMinor: 100 },
        { productId: PRODUCT_A_ID, quantity: 400_000_001, unitCostMinor: 100 },
      ]);
      expect(mergedOverflow.ok).toBe(false);
    });

    it("rejects a duplicate SKU with a conflicting unit cost", () => {
      const conflict = normalizePurchaseOrderLines([
        { productId: PRODUCT_A_ID, quantity: 1, unitCostMinor: 100 },
        { productId: PRODUCT_A_ID, quantity: 2, unitCostMinor: 200 },
      ]);

      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.message).toContain("same unit cost");
      }

      const threeLines = normalizePurchaseOrderLines([
        { productId: PRODUCT_C_ID, quantity: 1, unitCostMinor: 10 },
        { productId: PRODUCT_C_ID, quantity: 1, unitCostMinor: 10 },
        { productId: PRODUCT_C_ID, quantity: 1, unitCostMinor: 11 },
      ]);
      expect(threeLines.ok).toBe(false);
    });
  });

  describe("evaluatePurchaseOrderPermissions", () => {
    it("evaluates org_admin lifecycle gates and enforces creator/editor four-eyes block", () => {
      expect(evalFor({ role: "org_admin", status: "DRAFT" })).toEqual(
        makePerms({ canSubmit: true, canCancel: true }),
      );
      expect(evalFor({ role: "org_admin", status: "PENDING_APPROVAL" })).toEqual(
        makePerms({ canApprove: true, canReject: true, canCancel: true }),
      );
      expect(evalFor({ role: "org_admin", status: "APPROVED" })).toEqual(
        makePerms({ canCancel: true, canReceive: true }),
      );
      expect(evalFor({ role: "org_admin", status: "PARTIALLY_RECEIVED" })).toEqual(
        makePerms({ canReceive: true }),
      );
      for (const terminal of ["RECEIVED", "REJECTED", "CANCELLED"] as const) {
        expect(evalFor({ role: "org_admin", status: terminal })).toEqual(ALL_FALSE_PERMS);
      }

      // Creator and last editor are both blocked from approval/rejection.
      expect(
        evalFor({
          role: "org_admin",
          status: "PENDING_APPROVAL",
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ approveBlockedBySelfApproval: true, canCancel: true }));

      expect(
        evalFor({
          role: "org_admin",
          status: "PENDING_APPROVAL",
          lastEditedBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ approveBlockedBySelfApproval: true, canCancel: true }));

      // A prior approver who is neither creator nor editor cannot approve again,
      // but this is not reported as a self-approval block.
      expect(
        evalFor({
          role: "org_admin",
          status: "PENDING_APPROVAL",
          approvedBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canCancel: true }));
    });

    it("allows procurement_manager to submit drafts, cancel only own open orders, and receive", () => {
      expect(
        evalFor({
          role: "procurement_manager",
          status: "DRAFT",
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canSubmit: true, canCancel: true }));

      expect(
        evalFor({
          role: "procurement_manager",
          status: "DRAFT",
          createdBy: OTHER_USER_ID,
        }),
      ).toEqual(makePerms({ canSubmit: true }));

      expect(
        evalFor({
          role: "procurement_manager",
          status: "PENDING_APPROVAL",
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canCancel: true }));

      expect(
        evalFor({
          role: "procurement_manager",
          status: "PENDING_APPROVAL",
          createdBy: OTHER_USER_ID,
        }),
      ).toEqual(ALL_FALSE_PERMS);

      expect(
        evalFor({
          role: "procurement_manager",
          status: "APPROVED",
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canCancel: true, canReceive: true }));

      expect(
        evalFor({
          role: "procurement_manager",
          status: "APPROVED",
          createdBy: OTHER_USER_ID,
        }),
      ).toEqual(makePerms({ canReceive: true }));

      expect(
        evalFor({ role: "procurement_manager", status: "PARTIALLY_RECEIVED" }),
      ).toEqual(makePerms({ canReceive: true }));

      for (const status of ["RECEIVED", "REJECTED", "CANCELLED"] as const) {
        expect(
          evalFor({ role: "procurement_manager", status, createdBy: ACTOR_ID }),
          `procurement_manager on ${status}`,
        ).toEqual(ALL_FALSE_PERMS);
      }

      // procurement_manager can never approve/reject, on any status.
      for (const status of PURCHASE_ORDER_STATUSES) {
        const perms = evalFor({
          role: "procurement_manager",
          status,
          createdBy: OTHER_USER_ID,
          lastEditedBy: OTHER_USER_ID,
        });
        expect(perms.canApprove, `approve on ${status}`).toBe(false);
        expect(perms.canReject, `reject on ${status}`).toBe(false);
        expect(perms.approveBlockedBySelfApproval, `self-block on ${status}`).toBe(false);
      }
    });

    it("enforces destination branch_manager scoping and four-eyes block", () => {
      const dest = [DEST_BRANCH_ID];

      expect(
        evalFor({
          role: "branch_manager",
          status: "DRAFT",
          assignedBranchIds: dest,
        }),
      ).toEqual(makePerms({ canSubmit: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "PENDING_APPROVAL",
          assignedBranchIds: dest,
        }),
      ).toEqual(makePerms({ canApprove: true, canReject: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "PENDING_APPROVAL",
          assignedBranchIds: dest,
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ approveBlockedBySelfApproval: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "PENDING_APPROVAL",
          assignedBranchIds: dest,
          lastEditedBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ approveBlockedBySelfApproval: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "APPROVED",
          assignedBranchIds: dest,
        }),
      ).toEqual(makePerms({ canCancel: true, canReceive: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "PARTIALLY_RECEIVED",
          assignedBranchIds: dest,
        }),
      ).toEqual(makePerms({ canReceive: true }));

      for (const status of ["RECEIVED", "REJECTED", "CANCELLED"] as const) {
        expect(
          evalFor({
            role: "branch_manager",
            status,
            assignedBranchIds: dest,
            createdBy: ACTOR_ID,
          }),
        ).toEqual(ALL_FALSE_PERMS);
      }

      // A manager of an unrelated branch gets no permissions on any status.
      for (const status of PURCHASE_ORDER_STATUSES) {
        expect(
          evalFor({
            role: "branch_manager",
            status,
            assignedBranchIds: [OTHER_BRANCH_ID],
            createdBy: ACTOR_ID,
            lastEditedBy: ACTOR_ID,
          }),
          `unrelated branch manager on ${status}`,
        ).toEqual(ALL_FALSE_PERMS);
      }
    });

    it("returns all false for read_only_analyst and sales_staff across every status", () => {
      for (const role of ["read_only_analyst", "sales_staff"] as const) {
        for (const status of PURCHASE_ORDER_STATUSES) {
          expect(
            evalFor({
              role,
              status,
              assignedBranchIds: [DEST_BRANCH_ID, OTHER_BRANCH_ID],
              createdBy: ACTOR_ID,
              lastEditedBy: ACTOR_ID,
            }),
            `${role} on ${status}`,
          ).toEqual(ALL_FALSE_PERMS);
        }
      }
    });
  });
});
