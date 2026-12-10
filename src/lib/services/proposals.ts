import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  AuthorizedContext,
  BranchSummary,
  Database,
  Json,
  ProposalStatus,
  ProposalType,
  UserRole,
} from "@/types/database";

export const PROPOSAL_TERMINAL_STATUSES: ReadonlyArray<ProposalStatus> = [
  "REJECTED",
  "EXPIRED",
  "EXECUTED",
];

export const PROPOSAL_EDITABLE_STATUSES: ReadonlyArray<ProposalStatus> = [
  "PENDING_REVIEW",
  "APPROVED",
  "EXECUTION_FAILED",
];

/** Terminal proposals accept no edits and no further review. */
export function isTerminalProposalStatus(status: ProposalStatus): boolean {
  return PROPOSAL_TERMINAL_STATUSES.includes(status);
}

/** Mirrors the DB edit gate: only non-terminal, non-executing proposals. */
export function canEditProposalStatus(status: ProposalStatus): boolean {
  return PROPOSAL_EDITABLE_STATUSES.includes(status);
}

/** 64 lowercase hex characters, as produced by sha256 in the database. */
export function isValidPayloadHash(hash: string): boolean {
  return /^[0-9a-f]{64}$/.test(hash.trim());
}

export interface ProposalApprovalView {
  id: string;
  versionNumber: number;
  payloadHash: string;
  decision: "APPROVED" | "REJECTED";
  decidedBy: string;
  decidedByLabel: string;
  reason: string | null;
  createdAt: string;
}

export interface ProposalExecutionView {
  id: string;
  versionNumber: number;
  payloadHash: string;
  executedBy: string;
  executedByLabel: string;
  status: "SUCCEEDED" | "FAILED";
  createdDocumentType: "TRANSFER" | "PURCHASE_ORDER" | null;
  createdDocumentId: string | null;
  failureReason: string | null;
  createdAt: string;
}

export interface ProposalPermissions {
  canEdit: boolean;
  canReview: boolean;
  canApprove: boolean;
  canReject: boolean;
  approveBlockedBySelfApproval: boolean;
  canExecute: boolean;
}

export interface ProposalView {
  id: string;
  proposalType: ProposalType;
  status: ProposalStatus;
  version: number;
  payloadHash: string;
  targetBranchId: string;
  targetBranchCode: string;
  sourceBranchId: string | null;
  sourceBranchCode: string | null;
  requestedBy: string;
  requestedByLabel: string;
  lastEditedBy: string | null;
  approvedBy: string | null;
  approvedByLabel: string | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  failureReason: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  payload: Json;
  rationale: string;
  evidence: Json;
  approvals: ProposalApprovalView[];
  executions: ProposalExecutionView[];
  permissions: ProposalPermissions;
}

export interface ProposalsWorkspaceData {
  branches: BranchSummary[];
  proposals: ProposalView[];
  statusCounts: Record<ProposalStatus | "ALL", number>;
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/**
 * Pure mirror of the DB review gates (fn_approve_proposal): role, proposal
 * type, branch scope, four-eyes, and status.
 */
export function evaluateProposalPermissions(params: {
  role: UserRole;
  userId: string;
  assignedBranchIds: ReadonlyArray<string>;
  status: ProposalStatus;
  proposalType: ProposalType;
  targetBranchId: string;
  sourceBranchId: string | null;
  requestedBy: string;
  lastEditedBy: string | null;
  canActTransfer: boolean;
  canActPo: boolean;
}): ProposalPermissions {
  const {
    role,
    userId,
    assignedBranchIds,
    status,
    proposalType,
    targetBranchId,
    sourceBranchId,
    requestedBy,
    lastEditedBy,
    canActTransfer,
    canActPo,
  } = params;

  const typePermitted =
    proposalType === "TRANSFER_PROPOSAL"
      ? canActTransfer
      : canActPo && (role === "org_admin" || role === "procurement_manager");

  const branchScoped =
    role !== "branch_manager" ||
    (proposalType === "TRANSFER_PROPOSAL"
      ? sourceBranchId !== null && assignedBranchIds.includes(sourceBranchId)
      : assignedBranchIds.includes(targetBranchId));

  const canReview =
    status === "PENDING_REVIEW" &&
    typePermitted &&
    branchScoped &&
    role !== "read_only_analyst" &&
    role !== "sales_staff";

  const isFourEyesBlocked = requestedBy === userId || lastEditedBy === userId;

  return {
    canEdit:
      canEditProposalStatus(status) &&
      typePermitted &&
      branchScoped &&
      role !== "read_only_analyst" &&
      role !== "sales_staff",
    canReview,
    canApprove: canReview && !isFourEyesBlocked,
    canReject: canReview && !isFourEyesBlocked,
    approveBlockedBySelfApproval: canReview && isFourEyesBlocked,
    canExecute:
      status === "APPROVED" &&
      typePermitted &&
      branchScoped &&
      role !== "read_only_analyst" &&
      role !== "sales_staff",
  };
}

function actorDisplay(
  userId: string | null,
  actorMap: Map<string, { fullName: string; email: string }>,
): string | null {
  if (!userId) return null;
  const actor = actorMap.get(userId);
  return actor ? `${actor.fullName} (${actor.email})` : userId.slice(0, 8);
}

/**
 * Loads scoped proposals with their latest payload, immutable approval and
 * execution history, plus branch metadata for the approvals workspace.
 */
export async function listProposalsWorkspace(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  options?: {
    statusFilter?: ProposalStatus | "ALL";
    page?: number;
    pageSize?: number;
    canActTransfer?: boolean;
    canActPo?: boolean;
  },
): Promise<ProposalsWorkspaceData> {
  const page = Math.max(1, options?.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, options?.pageSize ?? 12));
  const statusFilter = options?.statusFilter ?? "ALL";
  const canActTransfer = options?.canActTransfer ?? false;
  const canActPo = options?.canActPo ?? false;

  const [branchesRes, statusRowsRes] = await Promise.all([
    supabase
      .from("branches")
      .select("id, organization_id, code, name, is_active")
      .eq("organization_id", ctx.organization.id)
      .order("code", { ascending: true }),
    supabase
      .from("proposals")
      .select("id, status")
      .eq("organization_id", ctx.organization.id),
  ]);
  if (branchesRes.error) {
    throw new Error(`Failed loading branches: ${branchesRes.error.message}`);
  }
  if (statusRowsRes.error) {
    throw new Error(`Failed loading proposal summary: ${statusRowsRes.error.message}`);
  }

  const branches: BranchSummary[] = (branchesRes.data ?? []).map((b) => ({
    id: b.id,
    organizationId: b.organization_id,
    code: b.code,
    name: b.name,
    isActive: b.is_active,
  }));
  const branchMap = new Map(branches.map((b) => [b.id, b]));

  const statusCounts: Record<ProposalStatus | "ALL", number> = {
    ALL: 0,
    PENDING_REVIEW: 0,
    APPROVED: 0,
    REJECTED: 0,
    EXPIRED: 0,
    EXECUTED: 0,
    EXECUTION_FAILED: 0,
  };
  for (const row of statusRowsRes.data ?? []) {
    statusCounts.ALL += 1;
    statusCounts[row.status] += 1;
  }

  const offset = (page - 1) * pageSize;
  let pageQuery = supabase
    .from("proposals")
    .select("*", { count: "exact" })
    .eq("organization_id", ctx.organization.id)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false });
  if (statusFilter !== "ALL") {
    pageQuery = pageQuery.eq("status", statusFilter);
  }

  const {
    data: rows,
    count: totalCountRaw,
    error: listErr,
  } = await pageQuery.range(offset, offset + pageSize - 1);
  if (listErr) throw new Error(`Failed loading proposals: ${listErr.message}`);

  const proposals = rows ?? [];
  const totalCount = totalCountRaw ?? proposals.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  if (proposals.length === 0) {
    return {
      branches,
      proposals: [],
      statusCounts,
      totalCount,
      page,
      pageSize,
      totalPages,
    };
  }

  const proposalIds = proposals.map((p) => p.id);
  const [versionsRes, approvalsRes, executionsRes] = await Promise.all([
    supabase
      .from("proposal_versions")
      .select("*")
      .eq("organization_id", ctx.organization.id)
      .in("proposal_id", proposalIds)
      .order("version_number", { ascending: false }),
    supabase
      .from("proposal_approvals")
      .select("*")
      .eq("organization_id", ctx.organization.id)
      .in("proposal_id", proposalIds)
      .order("created_at", { ascending: false }),
    supabase
      .from("proposal_executions")
      .select("*")
      .eq("organization_id", ctx.organization.id)
      .in("proposal_id", proposalIds)
      .order("created_at", { ascending: false }),
  ]);
  if (versionsRes.error) {
    throw new Error(`Failed loading proposal versions: ${versionsRes.error.message}`);
  }
  if (approvalsRes.error) {
    throw new Error(`Failed loading proposal approvals: ${approvalsRes.error.message}`);
  }
  if (executionsRes.error) {
    throw new Error(`Failed loading proposal executions: ${executionsRes.error.message}`);
  }

  const actorIds = [
    ...new Set(
      [
        ...proposals.flatMap((p) => [
          p.requested_by,
          p.last_edited_by,
          p.approved_by,
          p.rejected_by,
        ]),
        ...(approvalsRes.data ?? []).map((a) => a.decided_by),
        ...(executionsRes.data ?? []).map((e) => e.executed_by),
      ].filter((v): v is string => Boolean(v)),
    ),
  ];
  const actorMap = new Map<string, { fullName: string; email: string }>();
  if (actorIds.length > 0) {
    const { data: profiles, error: profileErr } = await supabase
      .from("user_profiles")
      .select("id, full_name, email")
      .in("id", actorIds);
    if (profileErr)
      throw new Error(`Failed loading actor profiles: ${profileErr.message}`);
    for (const p of profiles ?? []) {
      actorMap.set(p.id, { fullName: p.full_name, email: p.email });
    }
  }

  const latestVersionByProposal = new Map<string, (typeof versionsRes.data)[number]>();
  for (const version of versionsRes.data ?? []) {
    if (!latestVersionByProposal.has(version.proposal_id)) {
      latestVersionByProposal.set(version.proposal_id, version);
    }
  }
  const approvalsByProposal = new Map<string, NonNullable<typeof approvalsRes.data>>();
  for (const approval of approvalsRes.data ?? []) {
    const list = approvalsByProposal.get(approval.proposal_id) ?? [];
    list.push(approval);
    approvalsByProposal.set(approval.proposal_id, list);
  }
  const executionsByProposal = new Map<string, NonNullable<typeof executionsRes.data>>();
  for (const execution of executionsRes.data ?? []) {
    const list = executionsByProposal.get(execution.proposal_id) ?? [];
    list.push(execution);
    executionsByProposal.set(execution.proposal_id, list);
  }

  const mapped: ProposalView[] = proposals.map((row) => {
    const version = latestVersionByProposal.get(row.id);
    const target = branchMap.get(row.target_branch_id);
    const source = row.source_branch_id ? branchMap.get(row.source_branch_id) : null;
    return {
      id: row.id,
      proposalType: row.proposal_type,
      status: row.status,
      version: row.current_version,
      payloadHash: row.current_payload_hash,
      targetBranchId: row.target_branch_id,
      targetBranchCode: target?.code ?? "?",
      sourceBranchId: row.source_branch_id,
      sourceBranchCode: source?.code ?? null,
      requestedBy: row.requested_by,
      requestedByLabel:
        actorDisplay(row.requested_by, actorMap) ?? row.requested_by.slice(0, 8),
      lastEditedBy: row.last_edited_by,
      approvedBy: row.approved_by,
      approvedByLabel: actorDisplay(row.approved_by, actorMap),
      approvedAt: row.approved_at,
      rejectedBy: row.rejected_by,
      rejectedAt: row.rejected_at,
      rejectionReason: row.rejection_reason,
      failureReason: row.failure_reason,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      payload: version?.payload_json ?? {},
      rationale: version?.rationale_summary ?? "",
      evidence: version?.evidence_refs ?? [],
      approvals: (approvalsByProposal.get(row.id) ?? []).map((a) => ({
        id: a.id,
        versionNumber: a.version_number,
        payloadHash: a.payload_hash,
        decision: a.decision,
        decidedBy: a.decided_by,
        decidedByLabel: actorDisplay(a.decided_by, actorMap) ?? a.decided_by.slice(0, 8),
        reason: a.reason,
        createdAt: a.created_at,
      })),
      executions: (executionsByProposal.get(row.id) ?? []).map((e) => ({
        id: e.id,
        versionNumber: e.version_number,
        payloadHash: e.payload_hash,
        executedBy: e.executed_by,
        executedByLabel:
          actorDisplay(e.executed_by, actorMap) ?? e.executed_by.slice(0, 8),
        status: e.status,
        createdDocumentType: e.created_document_type,
        createdDocumentId: e.created_document_id,
        failureReason: e.failure_reason,
        createdAt: e.created_at,
      })),
      permissions: evaluateProposalPermissions({
        role: ctx.role,
        userId: ctx.user.id,
        assignedBranchIds: ctx.assignedBranchIds,
        status: row.status,
        proposalType: row.proposal_type,
        targetBranchId: row.target_branch_id,
        sourceBranchId: row.source_branch_id,
        requestedBy: row.requested_by,
        lastEditedBy: row.last_edited_by,
        canActTransfer,
        canActPo,
      }),
    };
  });

  return {
    branches,
    proposals: mapped,
    statusCounts,
    totalCount,
    page,
    pageSize,
    totalPages,
  };
}
