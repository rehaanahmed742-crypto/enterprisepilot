"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuthorizedContext } from "@/lib/auth/context";
import { hasAuthorizedBranch } from "@/lib/auth/permissions";
import { normalizeTransferDraftLines } from "@/lib/services/transfers";
import { mapSupabaseRpcError } from "@/lib/supabase/rpc";
import type { ActionResult, TransferStatus } from "@/types/database";

const TRANSFER_LINE_SCHEMA = z.object({
  productId: z.uuid("Valid product selection is required."),
  quantity: z
    .number()
    .int("Transfer quantity must be a whole integer.")
    .min(1, "Transfer quantity must be at least 1.")
    .max(1_000_000_000, "Transfer quantity exceeds safe bounds."),
});

const CREATE_TRANSFER_SCHEMA = z
  .object({
    sourceBranchId: z.uuid("Valid source branch is required."),
    destinationBranchId: z.uuid("Valid destination branch is required."),
    items: z
      .array(TRANSFER_LINE_SCHEMA)
      .min(1, "Add at least one SKU to the transfer.")
      .max(200, "Cannot exceed 200 line items per transfer."),
    submitImmediately: z.boolean().optional(),
  })
  .refine((value) => value.sourceBranchId !== value.destinationBranchId, {
    message: "Source and destination branches must differ.",
    path: ["destinationBranchId"],
  });

const SUBMIT_TRANSFER_SCHEMA = z.object({
  transferId: z.uuid("Valid transfer ID is required."),
});

const APPROVE_TRANSFER_SCHEMA = z
  .object({
    transferId: z.uuid("Valid transfer ID is required."),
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
        message: "A rejection reason is required when declining a transfer.",
      });
    }
  });

const CANCEL_TRANSFER_SCHEMA = z.object({
  transferId: z.uuid("Valid transfer ID is required."),
  reason: z
    .string()
    .trim()
    .min(1, "Cancellation reason is required.")
    .max(1000, "Cancellation reason must be 1000 characters or fewer."),
});

const IDEMPOTENT_TRANSFER_SCHEMA = z.object({
  transferId: z.uuid("Valid transfer ID is required."),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, "Idempotency key must be at least 8 characters.")
    .max(200, "Idempotency key must be 200 characters or fewer."),
});

export interface TransferLifecycleResult {
  transferId: string;
  status: TransferStatus;
  version: number;
  ledgerEntryIds?: string[];
}

function revalidateTransferPaths() {
  revalidatePath("/transfers");
  revalidatePath("/inventory");
  revalidatePath("/activity");
  revalidatePath("/");
}

export async function createTransferAction(input: {
  sourceBranchId: string;
  destinationBranchId: string;
  items: Array<{ productId: string; quantity: number }>;
  submitImmediately?: boolean;
}): Promise<ActionResult<TransferLifecycleResult>> {
  const parsed = CREATE_TRANSFER_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid transfer request.",
      },
    };
  }

  const normalized = normalizeTransferDraftLines(parsed.data.items);
  if (!normalized.ok) {
    return {
      ok: false,
      error: { code: "VALIDATION_ERROR", message: normalized.message },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "transfers:request",
  });
  if (!auth.ok) return auth;

  if (
    auth.context.role === "branch_manager" &&
    !hasAuthorizedBranch(auth.context, parsed.data.sourceBranchId) &&
    !hasAuthorizedBranch(auth.context, parsed.data.destinationBranchId)
  ) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Branch managers must hold access to the source or destination branch.",
      },
    };
  }

  const { data: createdRaw, error: createErr } = await auth.supabase.rpc(
    "fn_create_transfer",
    {
      p_source_branch_id: parsed.data.sourceBranchId,
      p_destination_branch_id: parsed.data.destinationBranchId,
      p_items: normalized.items,
    },
  );
  if (createErr) {
    return { ok: false, error: mapSupabaseRpcError(createErr) };
  }

  const created = createdRaw as unknown as TransferLifecycleResult;

  if (parsed.data.submitImmediately) {
    const { data: submittedRaw, error: submitErr } = await auth.supabase.rpc(
      "fn_submit_transfer",
      {
        p_transfer_id: created.transferId,
      },
    );
    if (submitErr) {
      revalidateTransferPaths();
      return { ok: false, error: mapSupabaseRpcError(submitErr) };
    }
    revalidateTransferPaths();
    return { ok: true, data: submittedRaw as unknown as TransferLifecycleResult };
  }

  revalidateTransferPaths();
  return { ok: true, data: created };
}

export async function submitTransferAction(input: {
  transferId: string;
}): Promise<ActionResult<TransferLifecycleResult>> {
  const parsed = SUBMIT_TRANSFER_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid transfer ID.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "transfers:request",
  });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_submit_transfer", {
    p_transfer_id: parsed.data.transferId,
  });
  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidateTransferPaths();
  return { ok: true, data: data as unknown as TransferLifecycleResult };
}

export async function approveTransferAction(input: {
  transferId: string;
  decision: boolean;
  reason?: string;
}): Promise<ActionResult<TransferLifecycleResult>> {
  const parsed = APPROVE_TRANSFER_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid approval request.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "transfers:approve_source",
  });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_approve_transfer", {
    p_transfer_id: parsed.data.transferId,
    p_decision: parsed.data.decision,
    p_reason: parsed.data.reason?.trim() ?? "",
  });
  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidateTransferPaths();
  return { ok: true, data: data as unknown as TransferLifecycleResult };
}

export async function cancelTransferAction(input: {
  transferId: string;
  reason: string;
}): Promise<ActionResult<TransferLifecycleResult>> {
  const parsed = CANCEL_TRANSFER_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid cancellation request.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "transfers:cancel",
  });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_cancel_transfer", {
    p_transfer_id: parsed.data.transferId,
    p_reason: parsed.data.reason,
  });
  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidateTransferPaths();
  return { ok: true, data: data as unknown as TransferLifecycleResult };
}

export async function dispatchTransferAction(input: {
  transferId: string;
  idempotencyKey: string;
}): Promise<ActionResult<TransferLifecycleResult>> {
  const parsed = IDEMPOTENT_TRANSFER_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid dispatch request.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "transfers:dispatch_source",
  });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_dispatch_transfer", {
    p_transfer_id: parsed.data.transferId,
    p_idempotency_key: parsed.data.idempotencyKey,
  });
  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidateTransferPaths();
  return { ok: true, data: data as unknown as TransferLifecycleResult };
}

export async function receiveTransferAction(input: {
  transferId: string;
  idempotencyKey: string;
}): Promise<ActionResult<TransferLifecycleResult>> {
  const parsed = IDEMPOTENT_TRANSFER_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid receipt request.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "transfers:receive_dest",
  });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_receive_transfer", {
    p_transfer_id: parsed.data.transferId,
    p_idempotency_key: parsed.data.idempotencyKey,
  });
  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidateTransferPaths();
  return { ok: true, data: data as unknown as TransferLifecycleResult };
}
