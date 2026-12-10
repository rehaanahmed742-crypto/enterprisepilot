"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuthorizedContext } from "@/lib/auth/context";
import { hasAuthorizedBranch } from "@/lib/auth/permissions";
import { normalizePurchaseOrderLines } from "@/lib/services/procurement";
import { mapSupabaseRpcError } from "@/lib/supabase/rpc";
import type { ActionResult, PurchaseOrderStatus } from "@/types/database";

const SUPPLIER_SCHEMA = z.object({
  supplierId: z.uuid("Valid supplier ID is required.").nullable().optional(),
  code: z
    .string()
    .trim()
    .min(1, "Supplier code is required.")
    .max(32, "Supplier code must be 32 characters or fewer.")
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Use letters, digits, hyphen, or underscore."),
  name: z
    .string()
    .trim()
    .min(1, "Supplier name is required.")
    .max(120, "Supplier name is too long."),
  leadTimeDays: z
    .number()
    .int("Lead time must be a whole number of days.")
    .min(0, "Lead time cannot be negative.")
    .max(3650, "Lead time exceeds safe bounds."),
  contactNotes: z.string().trim().max(1000, "Contact notes are too long.").optional(),
  isActive: z.boolean(),
});

const SUPPLIER_PRODUCT_SCHEMA = z.object({
  supplierId: z.uuid("Valid supplier is required."),
  productId: z.uuid("Valid SKU is required."),
  defaultUnitCostMinor: z
    .number()
    .int("Unit cost must be a whole minor amount.")
    .min(0, "Unit cost cannot be negative.")
    .max(9_007_199_254_740_991, "Unit cost exceeds safe bounds."),
  isPreferred: z.boolean(),
  isActive: z.boolean(),
});

const PO_LINE_SCHEMA = z.object({
  productId: z.uuid("Valid SKU selection is required."),
  quantity: z
    .number()
    .int("Ordered quantity must be a whole integer.")
    .min(1, "Ordered quantity must be at least 1.")
    .max(1_000_000_000, "Ordered quantity exceeds safe bounds."),
  unitCostMinor: z
    .number()
    .int("Unit cost must be a whole minor amount.")
    .min(0, "Unit cost cannot be negative.")
    .max(9_007_199_254_740_991, "Unit cost exceeds safe bounds."),
});

const CREATE_PO_SCHEMA = z.object({
  supplierId: z.uuid("Valid supplier is required."),
  destinationBranchId: z.uuid("Valid destination branch is required."),
  items: z
    .array(PO_LINE_SCHEMA)
    .min(1, "Add at least one line to the purchase order.")
    .max(200, "Cannot exceed 200 line items."),
  submitImmediately: z.boolean().optional(),
});

const PO_ID_SCHEMA = z.object({
  purchaseOrderId: z.uuid("Valid purchase order ID is required."),
});

const APPROVE_PO_SCHEMA = z
  .object({
    purchaseOrderId: z.uuid("Valid purchase order ID is required."),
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
        message: "A rejection reason is required when declining a purchase order.",
      });
    }
  });

const CANCEL_PO_SCHEMA = z.object({
  purchaseOrderId: z.uuid("Valid purchase order ID is required."),
  reason: z
    .string()
    .trim()
    .min(1, "Cancellation reason is required.")
    .max(1000, "Cancellation reason must be 1000 characters or fewer."),
});

const RECEIPT_LINE_SCHEMA = z.object({
  purchaseOrderItemId: z.uuid("Valid purchase order line is required."),
  receivedQty: z
    .number()
    .int("Received quantity must be a whole integer.")
    .min(1, "Received quantity must be at least 1.")
    .max(1_000_000_000, "Received quantity exceeds safe bounds."),
});

const RECORD_RECEIPT_SCHEMA = z.object({
  purchaseOrderId: z.uuid("Valid purchase order ID is required."),
  items: z.array(RECEIPT_LINE_SCHEMA).min(1, "Add at least one receipt line.").max(200),
  notes: z
    .string()
    .trim()
    .max(1000, "Receipt notes must be 1000 characters or fewer.")
    .optional(),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, "Idempotency key must be at least 8 characters.")
    .max(200, "Idempotency key must be 200 characters or fewer."),
});

export interface ProcurementLifecycleResult {
  purchaseOrderId: string;
  status: PurchaseOrderStatus;
  version?: number;
  totalMinor?: number;
  isInternalOnly?: boolean;
  goodsReceiptId?: string;
  purchaseOrderStatus?: PurchaseOrderStatus;
  remainingByItem?: Array<{
    purchaseOrderItemId: string;
    productId: string;
    orderedQty: number;
    receivedQty: number;
    remainingQty: number;
  }>;
}

function revalidateProcurementPaths() {
  revalidatePath("/procurement");
  revalidatePath("/inventory");
  revalidatePath("/activity");
  revalidatePath("/");
}

export async function upsertSupplierAction(input: {
  supplierId?: string | null;
  code: string;
  name: string;
  leadTimeDays: number;
  contactNotes?: string;
  isActive: boolean;
}): Promise<ActionResult<{ supplierId: string; code: string; name: string }>> {
  const parsed = SUPPLIER_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid supplier.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "procurement:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_upsert_supplier", {
    p_supplier_id: parsed.data.supplierId ?? null,
    p_code: parsed.data.code,
    p_name: parsed.data.name,
    p_lead_time_days: parsed.data.leadTimeDays,
    p_contact_notes: parsed.data.contactNotes?.trim() || null,
    p_is_active: parsed.data.isActive,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProcurementPaths();
  return {
    ok: true,
    data: data as unknown as { supplierId: string; code: string; name: string },
  };
}

export async function upsertSupplierProductAction(input: {
  supplierId: string;
  productId: string;
  defaultUnitCostMinor: number;
  isPreferred: boolean;
  isActive: boolean;
}): Promise<ActionResult<{ supplierProductId: string }>> {
  const parsed = SUPPLIER_PRODUCT_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid supplier SKU cost.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "procurement:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_upsert_supplier_product", {
    p_supplier_id: parsed.data.supplierId,
    p_product_id: parsed.data.productId,
    p_default_unit_cost_minor: parsed.data.defaultUnitCostMinor,
    p_is_preferred: parsed.data.isPreferred,
    p_is_active: parsed.data.isActive,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProcurementPaths();
  return { ok: true, data: data as unknown as { supplierProductId: string } };
}

export async function createPurchaseOrderAction(input: {
  supplierId: string;
  destinationBranchId: string;
  items: Array<{ productId: string; quantity: number; unitCostMinor: number }>;
  submitImmediately?: boolean;
}): Promise<ActionResult<ProcurementLifecycleResult>> {
  const parsed = CREATE_PO_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid purchase order.",
      },
    };
  }

  const normalized = normalizePurchaseOrderLines(parsed.data.items);
  if (!normalized.ok) {
    return {
      ok: false,
      error: { code: "VALIDATION_ERROR", message: normalized.message },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "procurement:manage" });
  if (!auth.ok) return auth;

  if (
    auth.context.role === "branch_manager" &&
    !hasAuthorizedBranch(auth.context, parsed.data.destinationBranchId)
  ) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Branch managers must hold access to the destination branch.",
      },
    };
  }

  const { data: createdRaw, error: createErr } = await auth.supabase.rpc(
    "fn_create_purchase_order",
    {
      p_supplier_id: parsed.data.supplierId,
      p_destination_branch_id: parsed.data.destinationBranchId,
      p_items: normalized.items,
    },
  );
  if (createErr) return { ok: false, error: mapSupabaseRpcError(createErr) };

  const created = createdRaw as unknown as ProcurementLifecycleResult;

  if (parsed.data.submitImmediately) {
    const { data: submittedRaw, error: submitErr } = await auth.supabase.rpc(
      "fn_submit_purchase_order",
      { p_purchase_order_id: created.purchaseOrderId },
    );
    if (submitErr) {
      revalidateProcurementPaths();
      return { ok: false, error: mapSupabaseRpcError(submitErr) };
    }
    revalidateProcurementPaths();
    return { ok: true, data: submittedRaw as unknown as ProcurementLifecycleResult };
  }

  revalidateProcurementPaths();
  return { ok: true, data: created };
}

export async function submitPurchaseOrderAction(input: {
  purchaseOrderId: string;
}): Promise<ActionResult<ProcurementLifecycleResult>> {
  const parsed = PO_ID_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid purchase order ID.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "procurement:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_submit_purchase_order", {
    p_purchase_order_id: parsed.data.purchaseOrderId,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProcurementPaths();
  return { ok: true, data: data as unknown as ProcurementLifecycleResult };
}

export async function approvePurchaseOrderAction(input: {
  purchaseOrderId: string;
  decision: boolean;
  reason?: string;
}): Promise<ActionResult<ProcurementLifecycleResult>> {
  const parsed = APPROVE_PO_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid approval request.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "procurement:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_approve_purchase_order", {
    p_purchase_order_id: parsed.data.purchaseOrderId,
    p_decision: parsed.data.decision,
    p_reason: parsed.data.reason?.trim() ?? "",
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProcurementPaths();
  return { ok: true, data: data as unknown as ProcurementLifecycleResult };
}

export async function cancelPurchaseOrderAction(input: {
  purchaseOrderId: string;
  reason: string;
}): Promise<ActionResult<ProcurementLifecycleResult>> {
  const parsed = CANCEL_PO_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid cancellation request.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "procurement:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_cancel_purchase_order", {
    p_purchase_order_id: parsed.data.purchaseOrderId,
    p_reason: parsed.data.reason,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProcurementPaths();
  return { ok: true, data: data as unknown as ProcurementLifecycleResult };
}

export async function recordGoodsReceiptAction(input: {
  purchaseOrderId: string;
  items: Array<{ purchaseOrderItemId: string; receivedQty: number }>;
  notes?: string;
  idempotencyKey: string;
}): Promise<ActionResult<ProcurementLifecycleResult>> {
  const parsed = RECORD_RECEIPT_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid goods receipt.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "procurement:goods_receipt",
  });
  if (!auth.ok) return auth;

  // Mirror the DB branch-scope rule before invoking the RPC.
  const po = await auth.supabase
    .from("purchase_orders")
    .select("destination_branch_id, status")
    .eq("organization_id", auth.context.organization.id)
    .eq("id", parsed.data.purchaseOrderId)
    .maybeSingle();
  if (po.error) return { ok: false, error: mapSupabaseRpcError(po.error) };
  if (!po.data) {
    return {
      ok: false,
      error: { code: "NOT_FOUND", message: "Purchase order not found." },
    };
  }
  if (
    auth.context.role === "branch_manager" &&
    !hasAuthorizedBranch(auth.context, po.data.destination_branch_id)
  ) {
    return {
      ok: false,
      error: { code: "FORBIDDEN", message: "No access to the destination branch." },
    };
  }
  if (po.data.status !== "APPROVED" && po.data.status !== "PARTIALLY_RECEIVED") {
    return {
      ok: false,
      error: {
        code: "INVALID_STATE",
        message: "Only approved or partially received purchase orders can be received.",
      },
    };
  }

  const { data, error } = await auth.supabase.rpc("fn_record_goods_receipt", {
    p_purchase_order_id: parsed.data.purchaseOrderId,
    p_items: parsed.data.items,
    p_notes: parsed.data.notes?.trim() ?? "",
    p_idempotency_key: parsed.data.idempotencyKey,
  });
  if (error) return { ok: false, error: mapSupabaseRpcError(error) };

  revalidateProcurementPaths();
  return { ok: true, data: data as unknown as ProcurementLifecycleResult };
}
