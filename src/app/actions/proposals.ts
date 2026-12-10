"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ProposalPayloadSchema } from "@/lib/ai/types";
import { requireAuthorizedContext } from "@/lib/auth/context";
import { hasAuthorizedBranch } from "@/lib/auth/permissions";
import { isValidPayloadHash } from "@/lib/services/proposals";
import { mapSupabaseRpcError } from "@/lib/supabase/rpc";
import type { ActionResult, Json, ProposalStatus, ProposalType } from "@/types/database";

const HASH_SCHEMA = z
  .string()
  .trim()
  .length(64, "Payload hash must be exactly 64 hex characters.")
  .regex(/^[0-9a-f]{64}$/, "Payload hash must be lowercase hexadecimal.");

const IDEMPOTENCY_SCHEMA = z
  .string()
  .trim()
  .min(8, "Idempotency key must be at least 8 characters.")
  .max(200, "Idempotency key must be 200 characters or fewer.");

const RATIONALE_SCHEMA = z
  .string()
  .trim()
  .min(1, "Rationale is required.")
  .max(2000, "Rationale must be 2000 characters or fewer.");

const EVIDENCE_SCHEMA = z.array(z.unknown()).max(20, "At most 20 evidence references.");

const CREATE_PROPOSAL_SCHEMA = z
  .object({
    proposalType: z.enum(["TRANSFER_PROPOSAL", "INTERNAL_PO_PROPOSAL"]),
    targetBranchId: z.uuid("Valid target branch is required."),
    sourceBranchId: z.uuid("Valid source branch is required.").nullable().optional(),
    payload: z.unknown(),
    rationale: RATIONALE_SCHEMA,
    evidence: EVIDENCE_SCHEMA.optional(),
    idempotencyKey: IDEMPOTENCY_SCHEMA.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.proposalType === "TRANSFER_PROPOSAL") {
      if (!value.sourceBranchId) {
        ctx.addIssue({
          code: "custom",
          path: ["sourceBranchId"],
          message: "Transfer proposals require a source branch.",
        });
      } else if (value.sourceBranchId === value.targetBranchId) {
        ctx.addIssue({
          code: "custom",
          path: ["sourceBranchId"],
          message: "Source and target branches must differ.",
        });
      }
    } else if (value.sourceBranchId) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceBranchId"],
        message: "Internal PO proposals must not name a source branch.",
      });
    }
  });

const EDIT_PROPOSAL_SCHEMA = z.object({
  proposalId: z.uuid("Valid proposal ID is required."),
  expectedVersion: z.number().int().min(1, "Expected version must be >= 1."),
  payload: z.unknown(),
  rationale: RATIONALE_SCHEMA,
  evidence: EVIDENCE_SCHEMA.optional(),
});

const REVIEW_PROPOSAL_SCHEMA = z
  .object({
    proposalId: z.uuid("Valid proposal ID is required."),
    version: z.number().int().min(1, "Proposal version is required."),
    payloadHash: HASH_SCHEMA,
    decision: z.boolean(),
    reason: z
      .string()
      .trim()
      .max(1000, "Reason must be 1000 characters or fewer.")
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.decision && (!value.reason || value.reason.trim().length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["reason"],
        message: "A rejection reason is required when rejecting a proposal.",
      });
    }
  });

const EXECUTE_PROPOSAL_SCHEMA = z.object({
  proposalId: z.uuid("Valid proposal ID is required."),
  version: z.number().int().min(1, "Proposal version is required."),
  payloadHash: HASH_SCHEMA,
  idempotencyKey: IDEMPOTENCY_SCHEMA,
});

export interface ProposalLifecycleResult {
  ok?: boolean;
  proposalId: string;
  status: ProposalStatus;
  version?: number;
  payloadHash?: string;
  expiresAt?: string;
  documentType?: string;
  documentId?: string;
  code?: string;
  failureReason?: string;
}

function revalidateProposalPaths() {
  revalidatePath("/approvals");
  revalidatePath("/activity");
  revalidatePath("/inventory");
  revalidatePath("/transfers");
  revalidatePath("/procurement");
  revalidatePath("/");
}

function parsePayload(
  payload: unknown,
): { ok: true; value: Json } | { ok: false; message: string } {
  const parsed = ProposalPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      message: issue
        ? `${issue.path.join(".") || "payload"}: ${issue.message}`
        : "Invalid payload.",
    };
  }
  return { ok: true, value: parsed.data as Json };
}

export async function createProposalAction(input: {
  proposalType: ProposalType;
  targetBranchId: string;
  sourceBranchId?: string | null;
  payload: unknown;
  rationale: string;
  evidence?: unknown[];
  idempotencyKey?: string;
}): Promise<ActionResult<ProposalLifecycleResult>> {
  const parsed = CREATE_PROPOSAL_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid proposal.",
      },
    };
  }

  const payload = parsePayload(parsed.data.payload);
  if (!payload.ok) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: payload.message } };
  }

  const auth = await requireAuthorizedContext({
    capability:
      parsed.data.proposalType === "TRANSFER_PROPOSAL"
        ? "proposals:act_transfer"
        : "proposals:act_po",
  });
  if (!auth.ok) return auth;

  const sourceId = parsed.data.sourceBranchId ?? null;
  if (
    auth.context.role === "branch_manager" &&
    !hasAuthorizedBranch(auth.context, parsed.data.targetBranchId) &&
    !(sourceId && hasAuthorizedBranch(auth.context, sourceId))
  ) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Branch managers must hold access to a branch named by the proposal.",
      },
    };
  }

  const { data, error } = await auth.supabase.rpc("fn_create_proposal", {
    p_proposal_type: parsed.data.proposalType,
    p_target_branch_id: parsed.data.targetBranchId,
    p_source_branch_id: sourceId,
    p_payload: payload.value,
    p_rationale: parsed.data.rationale,
    p_evidence: (parsed.data.evidence ?? []) as Json,
    p_agent_run_id: null,
    p_idempotency_key: parsed.data.idempotencyKey ?? null,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProposalPaths();
  return { ok: true, data: data as unknown as ProposalLifecycleResult };
}

export async function editProposalAction(input: {
  proposalId: string;
  expectedVersion: number;
  payload: unknown;
  rationale: string;
  evidence?: unknown[];
}): Promise<ActionResult<ProposalLifecycleResult>> {
  const parsed = EDIT_PROPOSAL_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid proposal edit.",
      },
    };
  }

  const payload = parsePayload(parsed.data.payload);
  if (!payload.ok) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: payload.message } };
  }

  const auth = await requireAuthorizedContext();
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_edit_proposal", {
    p_proposal_id: parsed.data.proposalId,
    p_expected_version: parsed.data.expectedVersion,
    p_payload: payload.value,
    p_rationale: parsed.data.rationale,
    p_evidence: (parsed.data.evidence ?? []) as Json,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProposalPaths();
  return { ok: true, data: data as unknown as ProposalLifecycleResult };
}

export async function reviewProposalAction(input: {
  proposalId: string;
  version: number;
  payloadHash: string;
  decision: boolean;
  reason?: string;
}): Promise<ActionResult<ProposalLifecycleResult>> {
  const parsed = REVIEW_PROPOSAL_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid proposal review.",
      },
    };
  }
  if (!isValidPayloadHash(parsed.data.payloadHash)) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Payload hash must be 64 hex characters.",
      },
    };
  }

  const auth = await requireAuthorizedContext();
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_approve_proposal", {
    p_proposal_id: parsed.data.proposalId,
    p_version: parsed.data.version,
    p_payload_hash: parsed.data.payloadHash,
    p_decision: parsed.data.decision,
    p_reason: parsed.data.reason?.trim() ?? "",
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProposalPaths();
  return { ok: true, data: data as unknown as ProposalLifecycleResult };
}

export async function executeProposalAction(input: {
  proposalId: string;
  version: number;
  payloadHash: string;
  idempotencyKey: string;
}): Promise<ActionResult<ProposalLifecycleResult>> {
  const parsed = EXECUTE_PROPOSAL_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid proposal execution.",
      },
    };
  }
  if (!isValidPayloadHash(parsed.data.payloadHash)) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Payload hash must be 64 hex characters.",
      },
    };
  }

  const auth = await requireAuthorizedContext();
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_execute_proposal", {
    p_proposal_id: parsed.data.proposalId,
    p_version: parsed.data.version,
    p_payload_hash: parsed.data.payloadHash,
    p_idempotency_key: parsed.data.idempotencyKey,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProposalPaths();
  return { ok: true, data: data as unknown as ProposalLifecycleResult };
}

export async function expireStaleProposalsAction(): Promise<
  ActionResult<{ expiredCount: number }>
> {
  const auth = await requireAuthorizedContext();
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_expire_stale_proposals");
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProposalPaths();
  const raw = (data ?? {}) as Record<string, unknown>;
  return { ok: true, data: { expiredCount: Number(raw.expiredCount ?? 0) } };
}
