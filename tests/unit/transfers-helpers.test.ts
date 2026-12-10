import { describe, expect, it } from "vitest";
import {
  approveTransferAction,
  cancelTransferAction,
  createTransferAction,
  dispatchTransferAction,
  receiveTransferAction,
  submitTransferAction,
} from "@/app/actions/transfers";
import {
  evaluateTransferPermissions,
  normalizeTransferDraftLines,
  type TransferActionPermissions,
} from "@/lib/services/transfers";
import { TRANSFER_STATUSES, type TransferStatus, type UserRole } from "@/types/database";

const SRC_BRANCH_ID = "00000000-0000-4000-8000-000000000001";
const DST_BRANCH_ID = "00000000-0000-4000-8000-000000000002";
const OTHER_BRANCH_ID = "00000000-0000-4000-8000-000000000003";

const PRODUCT_A_ID = "00000000-0000-4000-8000-000000000011";
const PRODUCT_B_ID = "00000000-0000-4000-8000-000000000012";
const TRANSFER_ID = "00000000-0000-4000-8000-000000000021";

const ACTOR_ID = "00000000-0000-4000-8000-000000000101";
const OTHER_USER_ID = "00000000-0000-4000-8000-000000000102";

const ALL_FALSE_PERMS: TransferActionPermissions = {
  canSubmit: false,
  canApprove: false,
  canReject: false,
  approveBlockedBySelfApproval: false,
  canCancel: false,
  canDispatch: false,
  canReceive: false,
};

function makePerms(
  overrides: Partial<TransferActionPermissions> = {},
): TransferActionPermissions {
  return { ...ALL_FALSE_PERMS, ...overrides };
}

function evalFor(params: {
  role: UserRole;
  status: TransferStatus;
  userId?: string;
  assignedBranchIds?: string[];
  createdBy?: string;
  lastEditedBy?: string | null;
}): TransferActionPermissions {
  return evaluateTransferPermissions({
    role: params.role,
    userId: params.userId ?? ACTOR_ID,
    assignedBranchIds: params.assignedBranchIds ?? [],
    status: params.status,
    sourceBranchId: SRC_BRANCH_ID,
    destinationBranchId: DST_BRANCH_ID,
    createdBy: params.createdBy ?? OTHER_USER_ID,
    lastEditedBy: params.lastEditedBy ?? null,
  });
}

describe("Stage 08 transfer helper functions & action validation", () => {
  describe("normalizeTransferDraftLines", () => {
    it("merges duplicate productIds and sorts output deterministically by productId", () => {
      const result = normalizeTransferDraftLines([
        { productId: PRODUCT_B_ID, quantity: 3 },
        { productId: PRODUCT_A_ID, quantity: 2 },
        { productId: PRODUCT_B_ID, quantity: 5 },
        { productId: PRODUCT_A_ID, quantity: 4 },
      ]);

      expect(result).toEqual({
        ok: true,
        items: [
          { productId: PRODUCT_A_ID, quantity: 6 },
          { productId: PRODUCT_B_ID, quantity: 8 },
        ],
      });
    });

    it("accepts boundary quantity 1,000,000,000 when single or merged", () => {
      expect(
        normalizeTransferDraftLines([
          { productId: PRODUCT_B_ID, quantity: 600_000_000 },
          { productId: PRODUCT_B_ID, quantity: 400_000_000 },
        ]),
      ).toEqual({
        ok: true,
        items: [{ productId: PRODUCT_B_ID, quantity: 1_000_000_000 }],
      });
    });

    it("rejects empty arrays, >200 lines, and missing productIds", () => {
      const empty = normalizeTransferDraftLines([]);
      expect(empty.ok).toBe(false);

      const tooMany = normalizeTransferDraftLines(
        Array.from({ length: 201 }, (_, idx) => ({
          productId: `00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}`,
          quantity: 1,
        })),
      );
      expect(tooMany.ok).toBe(false);

      const missingProduct = normalizeTransferDraftLines([
        { productId: "", quantity: 2 },
      ]);
      expect(missingProduct.ok).toBe(false);
    });

    it("rejects zero, negative, non-integer, >1e9 single quantities, and combined >1e9 overflow", () => {
      for (const badQty of [
        0,
        -1,
        1.5,
        Number.NaN,
        Number.POSITIVE_INFINITY,
        1_000_000_001,
      ]) {
        const res = normalizeTransferDraftLines([
          { productId: PRODUCT_A_ID, quantity: badQty },
        ]);
        expect(res.ok, `quantity ${String(badQty)} must be rejected`).toBe(false);
      }

      const mergedOverflow = normalizeTransferDraftLines([
        { productId: PRODUCT_A_ID, quantity: 600_000_000 },
        { productId: PRODUCT_A_ID, quantity: 400_000_001 },
      ]);
      expect(mergedOverflow.ok).toBe(false);
    });
  });

  describe("evaluateTransferPermissions", () => {
    it("evaluates org_admin lifecycle transitions and enforces creator/editor four-eyes block", () => {
      expect(evalFor({ role: "org_admin", status: "DRAFT" })).toEqual(
        makePerms({ canSubmit: true, canCancel: true }),
      );
      expect(evalFor({ role: "org_admin", status: "REQUESTED" })).toEqual(
        makePerms({ canApprove: true, canReject: true, canCancel: true }),
      );
      expect(evalFor({ role: "org_admin", status: "APPROVED" })).toEqual(
        makePerms({ canCancel: true, canDispatch: true }),
      );
      expect(evalFor({ role: "org_admin", status: "DISPATCHED" })).toEqual(
        makePerms({ canReceive: true }),
      );
      for (const terminal of ["RECEIVED", "REJECTED", "CANCELLED"] as const) {
        expect(evalFor({ role: "org_admin", status: terminal })).toEqual(ALL_FALSE_PERMS);
      }

      // Creator blocked from self-approval/rejection on REQUESTED
      expect(
        evalFor({ role: "org_admin", status: "REQUESTED", createdBy: ACTOR_ID }),
      ).toEqual(
        makePerms({
          approveBlockedBySelfApproval: true,
          canCancel: true,
        }),
      );

      // Last editor also blocked from approval/rejection on REQUESTED
      expect(
        evalFor({
          role: "org_admin",
          status: "REQUESTED",
          createdBy: OTHER_USER_ID,
          lastEditedBy: ACTOR_ID,
        }),
      ).toEqual(
        makePerms({
          approveBlockedBySelfApproval: true,
          canCancel: true,
        }),
      );

      // Four-eyes rule does not block dispatch or receipt by creator
      expect(
        evalFor({ role: "org_admin", status: "APPROVED", createdBy: ACTOR_ID }),
      ).toEqual(makePerms({ canCancel: true, canDispatch: true }));
      expect(
        evalFor({ role: "org_admin", status: "DISPATCHED", createdBy: ACTOR_ID }),
      ).toEqual(makePerms({ canReceive: true }));
    });

    it("allows procurement_manager to submit drafts and cancel only own DRAFT/REQUESTED", () => {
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
      ).toEqual(makePerms({ canSubmit: true, canCancel: false }));

      expect(
        evalFor({
          role: "procurement_manager",
          status: "REQUESTED",
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canCancel: true }));

      expect(
        evalFor({
          role: "procurement_manager",
          status: "REQUESTED",
          createdBy: OTHER_USER_ID,
        }),
      ).toEqual(ALL_FALSE_PERMS);

      for (const status of [
        "APPROVED",
        "DISPATCHED",
        "RECEIVED",
        "REJECTED",
        "CANCELLED",
      ] as const) {
        expect(
          evalFor({
            role: "procurement_manager",
            status,
            createdBy: ACTOR_ID,
          }),
          `procurement_manager on own ${status}`,
        ).toEqual(ALL_FALSE_PERMS);
      }
    });

    it("enforces source vs destination branch_manager privileges and cancellation creator guard", () => {
      // Source branch manager
      expect(
        evalFor({
          role: "branch_manager",
          status: "DRAFT",
          assignedBranchIds: [SRC_BRANCH_ID],
        }),
      ).toEqual(makePerms({ canSubmit: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "REQUESTED",
          assignedBranchIds: [SRC_BRANCH_ID],
        }),
      ).toEqual(makePerms({ canApprove: true, canReject: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "REQUESTED",
          assignedBranchIds: [SRC_BRANCH_ID],
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ approveBlockedBySelfApproval: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "REQUESTED",
          assignedBranchIds: [SRC_BRANCH_ID],
          createdBy: OTHER_USER_ID,
          lastEditedBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ approveBlockedBySelfApproval: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "APPROVED",
          assignedBranchIds: [SRC_BRANCH_ID],
        }),
      ).toEqual(makePerms({ canCancel: true, canDispatch: true }));

      for (const status of ["DISPATCHED", "RECEIVED", "REJECTED", "CANCELLED"] as const) {
        expect(
          evalFor({
            role: "branch_manager",
            status,
            assignedBranchIds: [SRC_BRANCH_ID],
          }),
        ).toEqual(ALL_FALSE_PERMS);
      }

      // Destination branch manager
      expect(
        evalFor({
          role: "branch_manager",
          status: "DRAFT",
          assignedBranchIds: [DST_BRANCH_ID],
          createdBy: OTHER_USER_ID,
        }),
      ).toEqual(makePerms({ canSubmit: true, canCancel: false }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "DRAFT",
          assignedBranchIds: [DST_BRANCH_ID],
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canSubmit: true, canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "REQUESTED",
          assignedBranchIds: [DST_BRANCH_ID],
          createdBy: OTHER_USER_ID,
        }),
      ).toEqual(ALL_FALSE_PERMS);

      expect(
        evalFor({
          role: "branch_manager",
          status: "REQUESTED",
          assignedBranchIds: [DST_BRANCH_ID],
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "APPROVED",
          assignedBranchIds: [DST_BRANCH_ID],
          createdBy: OTHER_USER_ID,
        }),
      ).toEqual(ALL_FALSE_PERMS);

      expect(
        evalFor({
          role: "branch_manager",
          status: "APPROVED",
          assignedBranchIds: [DST_BRANCH_ID],
          createdBy: ACTOR_ID,
        }),
      ).toEqual(makePerms({ canCancel: true }));

      expect(
        evalFor({
          role: "branch_manager",
          status: "DISPATCHED",
          assignedBranchIds: [DST_BRANCH_ID],
        }),
      ).toEqual(makePerms({ canReceive: true }));

      for (const status of ["RECEIVED", "REJECTED", "CANCELLED"] as const) {
        expect(
          evalFor({
            role: "branch_manager",
            status,
            assignedBranchIds: [DST_BRANCH_ID],
            createdBy: ACTOR_ID,
          }),
        ).toEqual(ALL_FALSE_PERMS);
      }

      // Unrelated branch manager gets zero permissions across every status
      for (const status of TRANSFER_STATUSES) {
        expect(
          evalFor({
            role: "branch_manager",
            status,
            assignedBranchIds: [OTHER_BRANCH_ID],
            createdBy: ACTOR_ID,
          }),
        ).toEqual(ALL_FALSE_PERMS);
      }
    });

    it("returns all false for read_only_analyst and sales_staff across every status", () => {
      for (const role of ["read_only_analyst", "sales_staff"] as const) {
        for (const status of TRANSFER_STATUSES) {
          expect(
            evalFor({
              role,
              status,
              assignedBranchIds: [SRC_BRANCH_ID, DST_BRANCH_ID],
              createdBy: ACTOR_ID,
            }),
            `${role} on ${status}`,
          ).toEqual(ALL_FALSE_PERMS);
        }
      }
    });
  });

  describe("transfer server action Zod schema validation", () => {
    it("rejects malformed transfer payloads before auth or database calls", async () => {
      const sameBranch = await createTransferAction({
        sourceBranchId: SRC_BRANCH_ID,
        destinationBranchId: SRC_BRANCH_ID,
        items: [{ productId: PRODUCT_A_ID, quantity: 1 }],
      });
      expect(sameBranch.ok).toBe(false);
      if (!sameBranch.ok) expect(sameBranch.error.code).toBe("VALIDATION_ERROR");

      const emptyItems = await createTransferAction({
        sourceBranchId: SRC_BRANCH_ID,
        destinationBranchId: DST_BRANCH_ID,
        items: [],
      });
      expect(emptyItems.ok).toBe(false);
      if (!emptyItems.ok) expect(emptyItems.error.code).toBe("VALIDATION_ERROR");

      const badSubmit = await submitTransferAction({ transferId: "not-a-uuid" });
      expect(badSubmit.ok).toBe(false);
      if (!badSubmit.ok) expect(badSubmit.error.code).toBe("VALIDATION_ERROR");

      const rejectWithoutReason = await approveTransferAction({
        transferId: TRANSFER_ID,
        decision: false,
        reason: "   ",
      });
      expect(rejectWithoutReason.ok).toBe(false);
      if (!rejectWithoutReason.ok) {
        expect(rejectWithoutReason.error.code).toBe("VALIDATION_ERROR");
      }

      const cancelWithoutReason = await cancelTransferAction({
        transferId: TRANSFER_ID,
        reason: "   ",
      });
      expect(cancelWithoutReason.ok).toBe(false);
      if (!cancelWithoutReason.ok) {
        expect(cancelWithoutReason.error.code).toBe("VALIDATION_ERROR");
      }

      const shortDispatchKey = await dispatchTransferAction({
        transferId: TRANSFER_ID,
        idempotencyKey: "short",
      });
      expect(shortDispatchKey.ok).toBe(false);
      if (!shortDispatchKey.ok) {
        expect(shortDispatchKey.error.code).toBe("VALIDATION_ERROR");
      }

      const shortReceiveKey = await receiveTransferAction({
        transferId: TRANSFER_ID,
        idempotencyKey: "short",
      });
      expect(shortReceiveKey.ok).toBe(false);
      if (!shortReceiveKey.ok) {
        expect(shortReceiveKey.error.code).toBe("VALIDATION_ERROR");
      }
    });
  });
});
