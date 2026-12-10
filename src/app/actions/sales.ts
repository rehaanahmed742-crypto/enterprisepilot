"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuthorizedContext } from "@/lib/auth/context";
import { mapSupabaseRpcError } from "@/lib/supabase/rpc";
import type { ActionResult } from "@/types/database";

const SALE_LINE_SCHEMA = z.object({
  productId: z.uuid("Valid product selection is required."),
  quantity: z
    .number()
    .int("Sale quantity must be a whole integer.")
    .min(1, "Sale quantity must be at least 1.")
    .max(1_000_000_000, "Sale quantity exceeds safe bounds."),
});

const RECORD_SALE_SCHEMA = z.object({
  branchId: z.uuid("Valid branch selection is required."),
  items: z
    .array(SALE_LINE_SCHEMA)
    .min(1, "Add at least one item to record a sale.")
    .max(200, "Cannot exceed 200 line items per sale."),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, "Idempotency key must be at least 8 characters.")
    .max(200, "Idempotency key must be 200 characters or fewer."),
  notes: z
    .string()
    .trim()
    .max(1000, "Notes must be 1000 characters or fewer.")
    .nullable()
    .optional(),
});

const RETURN_LINE_SCHEMA = z.object({
  saleItemId: z.uuid("Valid sale line ID is required."),
  quantity: z
    .number()
    .int("Return quantity must be a whole integer.")
    .min(1, "Return quantity must be at least 1.")
    .max(1_000_000_000, "Return quantity exceeds safe bounds."),
  condition: z.enum(["RESTOCKABLE", "NON_RESTOCKABLE"]),
});

const RECORD_RETURN_SCHEMA = z.object({
  branchId: z.uuid("Valid branch selection is required."),
  originalSaleId: z.uuid("Valid original sale ID is required."),
  items: z
    .array(RETURN_LINE_SCHEMA)
    .min(1, "Select at least one return line item.")
    .max(200, "Cannot exceed 200 line items per return."),
  reason: z
    .string()
    .trim()
    .min(1, "Return reason is required.")
    .max(1000, "Return reason must be 1000 characters or fewer."),
  idempotencyKey: z
    .string()
    .trim()
    .min(8, "Idempotency key must be at least 8 characters.")
    .max(200, "Idempotency key must be 200 characters or fewer."),
});

export interface RecordSaleResult {
  saleId: string;
  branchId: string;
  totalMinor: number;
  currencyCode: string;
  currencyMinorUnits: number;
  completedAt: string;
  items: Array<{
    saleItemId: string;
    productId: string;
    quantity: number;
    unitPriceMinor: number;
    lineTotalMinor: number;
  }>;
}

export interface RecordReturnResult {
  returnId: string;
  originalSaleId: string;
  branchId: string;
  totalRefundMinor: number;
  completedAt: string;
  items: Array<{
    returnItemId: string;
    saleItemId: string;
    productId: string;
    quantity: number;
    condition: "RESTOCKABLE" | "NON_RESTOCKABLE";
    refundAmountMinor: number;
  }>;
}

export async function recordSaleAction(input: {
  branchId: string;
  items: Array<{ productId: string; quantity: number }>;
  idempotencyKey: string;
  notes?: string | null;
}): Promise<ActionResult<RecordSaleResult>> {
  const parsed = RECORD_SALE_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid sale request fields.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "sales:mutate",
    branchId: parsed.data.branchId,
  });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_record_sale", {
    p_branch_id: parsed.data.branchId,
    p_items: parsed.data.items,
    p_idempotency_key: parsed.data.idempotencyKey,
    p_notes: parsed.data.notes ?? null,
  });

  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidatePath("/sales");
  revalidatePath("/inventory");
  revalidatePath("/");
  return { ok: true, data: data as unknown as RecordSaleResult };
}

export async function recordReturnAction(input: {
  branchId: string;
  originalSaleId: string;
  items: Array<{
    saleItemId: string;
    quantity: number;
    condition: "RESTOCKABLE" | "NON_RESTOCKABLE";
  }>;
  reason: string;
  idempotencyKey: string;
}): Promise<ActionResult<RecordReturnResult>> {
  const parsed = RECORD_RETURN_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid return request fields.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "returns:mutate",
    branchId: parsed.data.branchId,
  });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_record_return", {
    p_branch_id: parsed.data.branchId,
    p_original_sale_id: parsed.data.originalSaleId,
    p_items: parsed.data.items,
    p_reason: parsed.data.reason,
    p_idempotency_key: parsed.data.idempotencyKey,
  });

  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidatePath("/sales");
  revalidatePath("/inventory");
  revalidatePath("/");
  return { ok: true, data: data as unknown as RecordReturnResult };
}
