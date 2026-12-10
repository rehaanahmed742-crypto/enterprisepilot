import { describe, expect, it } from "vitest";
import {
  canEditProposalStatus,
  evaluateProposalPermissions,
  isTerminalProposalStatus,
  isValidPayloadHash,
  PROPOSAL_EDITABLE_STATUSES,
  PROPOSAL_TERMINAL_STATUSES,
} from "@/lib/services/proposals";
import { PROPOSAL_STATUSES, type ProposalStatus, type UserRole } from "@/types/database";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const TARGET_BRANCH = "00000000-0000-4000-8000-000000000011";
const SOURCE_BRANCH = "00000000-0000-4000-8000-000000000012";

function evaluate(
  overrides: Partial<Parameters<typeof evaluateProposalPermissions>[0]> = {},
) {
  return evaluateProposalPermissions({
    role: "org_admin" as UserRole,
    userId: USER_ID,
    assignedBranchIds: [SOURCE_BRANCH, TARGET_BRANCH],
    status: "PENDING_REVIEW" as ProposalStatus,
    proposalType: "TRANSFER_PROPOSAL",
    targetBranchId: TARGET_BRANCH,
    sourceBranchId: SOURCE_BRANCH,
    requestedBy: OTHER_ID,
    lastEditedBy: null,
    canActTransfer: true,
    canActPo: true,
    ...overrides,
  });
}

describe("Stage 12 proposal helpers", () => {
  describe("status gates", () => {
    it("classifies terminal statuses exactly as REJECTED, EXPIRED, EXECUTED", () => {
      expect([...PROPOSAL_TERMINAL_STATUSES].sort()).toEqual(
        ["EXECUTED", "EXPIRED", "REJECTED"].sort(),
      );
      for (const status of PROPOSAL_STATUSES) {
        expect(isTerminalProposalStatus(status)).toBe(
          status === "REJECTED" || status === "EXPIRED" || status === "EXECUTED",
        );
      }
    });

    it("allows edits only on non-terminal statuses and partitions every status", () => {
      expect([...PROPOSAL_EDITABLE_STATUSES].sort()).toEqual(
        ["APPROVED", "EXECUTION_FAILED", "PENDING_REVIEW"].sort(),
      );
      for (const status of PROPOSAL_STATUSES) {
        expect(canEditProposalStatus(status)).toBe(!isTerminalProposalStatus(status));
      }
      expect(canEditProposalStatus("EXECUTED")).toBe(false);
      expect(canEditProposalStatus("PENDING_REVIEW")).toBe(true);
    });
  });

  describe("isValidPayloadHash", () => {
    it("accepts only 64 lowercase hex characters", () => {
      expect(isValidPayloadHash("a".repeat(64))).toBe(true);
      expect(isValidPayloadHash("0123456789abcdef".repeat(4))).toBe(true);
      expect(isValidPayloadHash("A".repeat(64))).toBe(false);
      expect(isValidPayloadHash("a".repeat(63))).toBe(false);
      expect(isValidPayloadHash("a".repeat(65))).toBe(false);
      expect(isValidPayloadHash(` ${"a".repeat(64)} `)).toBe(true);
      expect(isValidPayloadHash("z".repeat(64))).toBe(false);
      expect(isValidPayloadHash("")).toBe(false);
    });
  });

  describe("evaluateProposalPermissions", () => {
    it("lets an uninvolved org_admin approve, reject, edit, but not execute a pending proposal", () => {
      const perms = evaluate();
      expect(perms.canApprove).toBe(true);
      expect(perms.canReject).toBe(true);
      expect(perms.canReview).toBe(true);
      expect(perms.canEdit).toBe(true);
      expect(perms.canExecute).toBe(false);
      expect(perms.approveBlockedBySelfApproval).toBe(false);
    });

    it("blocks four-eyes self approval by the requester or the last editor", () => {
      const asRequester = evaluate({ requestedBy: USER_ID });
      expect(asRequester.canApprove).toBe(false);
      expect(asRequester.canReject).toBe(false);
      expect(asRequester.approveBlockedBySelfApproval).toBe(true);

      const asEditor = evaluate({ lastEditedBy: USER_ID });
      expect(asEditor.canApprove).toBe(false);
      expect(asEditor.approveBlockedBySelfApproval).toBe(true);
    });

    it("only permits execution of APPROVED proposals", () => {
      expect(evaluate({ status: "APPROVED" }).canExecute).toBe(true);
      expect(evaluate({ status: "APPROVED" }).canReview).toBe(false);
      for (const status of [
        "PENDING_REVIEW",
        "REJECTED",
        "EXPIRED",
        "EXECUTED",
        "EXECUTION_FAILED",
      ] as ProposalStatus[]) {
        expect(evaluate({ status }).canExecute).toBe(false);
      }
    });

    it("scopes branch managers to the source branch for transfers and the target branch for POs", () => {
      const assignedSource = evaluate({
        role: "branch_manager",
        assignedBranchIds: [SOURCE_BRANCH],
      });
      expect(assignedSource.canApprove).toBe(true);

      const assignedTargetOnly = evaluate({
        role: "branch_manager",
        assignedBranchIds: [TARGET_BRANCH],
      });
      expect(assignedTargetOnly.canApprove).toBe(false);
      expect(assignedTargetOnly.canEdit).toBe(false);

      const poAsTargetManager = evaluate({
        role: "branch_manager",
        assignedBranchIds: [TARGET_BRANCH],
        proposalType: "INTERNAL_PO_PROPOSAL",
        sourceBranchId: null,
      });
      // DB rule: branch managers may only review TRANSFER proposals (source branch).
      expect(poAsTargetManager.canApprove).toBe(false);
    });

    it("restricts procurement managers to internal PO proposals", () => {
      const transfer = evaluate({
        role: "procurement_manager",
        canActTransfer: false,
        canActPo: true,
      });
      expect(transfer.canApprove).toBe(false);
      expect(transfer.canEdit).toBe(false);

      const po = evaluate({
        role: "procurement_manager",
        proposalType: "INTERNAL_PO_PROPOSAL",
        sourceBranchId: null,
        canActTransfer: false,
        canActPo: true,
      });
      expect(po.canApprove).toBe(true);
      expect(po.canExecute).toBe(false);
    });

    it("denies analysts and sales staff every mutation while leaving them out of review", () => {
      for (const role of ["read_only_analyst", "sales_staff"] as UserRole[]) {
        const perms = evaluate({ role });
        expect(perms.canApprove).toBe(false);
        expect(perms.canReject).toBe(false);
        expect(perms.canEdit).toBe(false);
        expect(perms.canExecute).toBe(false);
      }
    });

    it("denies everything when the caller lacks the proposal capability", () => {
      const perms = evaluate({ canActTransfer: false, canActPo: false });
      expect(perms.canApprove).toBe(false);
      expect(perms.canEdit).toBe(false);
      expect(perms.canExecute).toBe(false);
    });
  });
});
