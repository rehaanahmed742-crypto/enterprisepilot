"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuthorizedContext } from "@/lib/auth/context";
import { deriveDeterministicUuid } from "@/lib/idempotency";
import { MAX_MINOR_UNITS } from "@/lib/money";
import { mapSupabaseRpcError } from "@/lib/supabase/rpc";
import {
  STOCK_REASON_CODES,
  type ActionResult,
  type StockReasonCode,
} from "@/types/database";

const UPSERT_PRODUCT_SCHEMA = z
  .object({
    productId: z.uuid("Invalid product ID.").nullable().optional(),
    sku: z
      .string()
      .trim()
      .regex(
        /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/,
        "SKU must be 1-64 alphanumeric characters (._- allowed).",
      ),
    name: z
      .string()
      .trim()
      .min(1, "Product name is required.")
      .max(120, "Product name must be 120 characters or fewer."),
    description: z
      .string()
      .trim()
      .max(2000, "Description must be 2000 characters or fewer.")
      .nullable()
      .optional(),
    category: z
      .string()
      .trim()
      .max(80, "Category must be 80 characters or fewer.")
      .nullable()
      .optional(),
    unitPriceMinor: z
      .number()
      .int("Unit price must be a whole minor-unit integer.")
      .min(0, "Unit price cannot be negative.")
      .max(MAX_MINOR_UNITS, "Unit price exceeds safe integer bounds."),
    reorderThreshold: z
      .number()
      .int("Reorder threshold must be a whole integer.")
      .min(0, "Reorder threshold cannot be negative.")
      .max(1_000_000_000, "Reorder threshold exceeds safe bounds."),
    isActive: z.boolean(),
    expectedVersion: z.number().int().min(1).nullable().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.productId && !value.expectedVersion) {
      ctx.addIssue({
        code: "custom",
        path: ["expectedVersion"],
        message: "Expected version is required when updating a product.",
      });
    }
  });

const ADJUST_STOCK_SCHEMA = z
  .object({
    branchId: z.uuid("Valid branch selection is required."),
    productId: z.uuid("Valid product selection is required."),
    availableDelta: z
      .number()
      .int("Stock adjustment must be a whole unit integer.")
      .refine((v) => v !== 0, "Adjustment quantity cannot be zero.")
      .refine(
        (v) => v >= -1_000_000_000 && v <= 1_000_000_000,
        "Adjustment quantity exceeds safe bounds.",
      ),
    reasonCode: z.enum(STOCK_REASON_CODES),
    sourceId: z.uuid("Source reference must be a valid UUID.").nullable().optional(),
    idempotencyKey: z
      .string()
      .trim()
      .min(8, "Idempotency key must be at least 8 characters.")
      .max(200, "Idempotency key must be 200 characters or fewer."),
    notes: z
      .string()
      .trim()
      .min(1, "Adjustment reason note is required.")
      .max(1000, "Notes must be 1000 characters or fewer."),
  })
  .superRefine((value, ctx) => {
    if (value.reasonCode === "REVERSAL" && !value.sourceId) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceId"],
        message: "Reversal requires the target stock ledger entry ID.",
      });
    }
    if (value.reasonCode === "DAMAGE_WRITE_OFF" && value.availableDelta > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["availableDelta"],
        message: "Damage write-offs must reduce stock (negative quantity).",
      });
    }
    if (value.reasonCode === "INITIAL_LOAD" && value.availableDelta < 0) {
      ctx.addIssue({
        code: "custom",
        path: ["availableDelta"],
        message: "Initial load / stock receiving must be positive.",
      });
    }
  });

export interface UpsertProductResult {
  productId: string;
  organizationId: string;
  sku: string;
  name: string;
  description: string | null;
  category: string | null;
  unitPriceMinor: number;
  reorderThreshold: number;
  isActive: boolean;
  version: number;
  updatedAt: string;
}

export interface AdjustStockResult {
  ledgerEntryId: string;
  productId: string;
  branchId: string;
  availableQty: number;
  inTransitQty: number;
}

export async function upsertProductAction(input: {
  productId?: string | null;
  sku: string;
  name: string;
  description?: string | null;
  category?: string | null;
  unitPriceMinor: number;
  reorderThreshold: number;
  isActive: boolean;
  expectedVersion?: number | null;
}): Promise<ActionResult<UpsertProductResult>> {
  const parsed = UPSERT_PRODUCT_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid product fields.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "catalog:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_upsert_product", {
    p_product_id: parsed.data.productId ?? null,
    p_sku: parsed.data.sku,
    p_name: parsed.data.name,
    p_description: parsed.data.description ?? null,
    p_category: parsed.data.category ?? null,
    p_unit_price_minor: parsed.data.unitPriceMinor,
    p_reorder_threshold: parsed.data.reorderThreshold,
    p_is_active: parsed.data.isActive,
    p_expected_version: parsed.data.expectedVersion ?? null,
  });

  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidatePath("/inventory");
  revalidatePath("/");
  return { ok: true, data: data as unknown as UpsertProductResult };
}

export async function adjustStockAction(input: {
  branchId: string;
  productId: string;
  availableDelta: number;
  reasonCode: StockReasonCode;
  sourceId?: string | null;
  idempotencyKey: string;
  notes: string;
}): Promise<ActionResult<AdjustStockResult>> {
  const parsed = ADJUST_STOCK_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid stock adjustment fields.",
      },
    };
  }

  const auth = await requireAuthorizedContext({
    capability: "inventory:adjust",
    branchId: parsed.data.branchId,
  });
  if (!auth.ok) return auth;

  const sourceId =
    parsed.data.sourceId ??
    deriveDeterministicUuid([
      "stock_movement",
      auth.context.organization.id,
      parsed.data.branchId,
      parsed.data.productId,
      parsed.data.reasonCode,
      parsed.data.idempotencyKey,
    ]);

  const { data, error } = await auth.supabase.rpc("fn_record_stock_movement", {
    p_branch_id: parsed.data.branchId,
    p_product_id: parsed.data.productId,
    p_delta: parsed.data.availableDelta,
    p_reason_code: parsed.data.reasonCode,
    p_source_id: sourceId,
    p_idempotency_key: parsed.data.idempotencyKey,
    p_notes: parsed.data.notes,
  });

  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidatePath("/inventory");
  revalidatePath("/");
  return { ok: true, data: data as unknown as AdjustStockResult };
}

export const recordStockMovementAction = adjustStockAction;
