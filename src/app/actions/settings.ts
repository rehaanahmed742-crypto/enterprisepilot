"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAuthorizedContext } from "@/lib/auth/context";
import { mapSupabaseRpcError } from "@/lib/supabase/rpc";
import { USER_ROLES, type ActionResult, type UserRole } from "@/types/database";

const UPSERT_BRANCH_SCHEMA = z.object({
  branchId: z.uuid().nullable().optional(),
  code: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/, "Invalid branch code format."),
  name: z
    .string()
    .trim()
    .min(1, "Branch name is required.")
    .max(120, "Branch name must be 120 characters or fewer."),
  isActive: z.boolean(),
});

const MANAGE_MEMBERSHIP_SCHEMA = z.object({
  targetUserId: z.uuid("Invalid target user ID."),
  role: z.enum(USER_ROLES),
  branchIds: z.array(z.uuid()).max(100),
  isActive: z.boolean(),
});

export async function upsertBranchAction(input: {
  branchId?: string | null;
  code: string;
  name: string;
  isActive: boolean;
}): Promise<
  ActionResult<{
    branchId: string;
    organizationId: string;
    code: string;
    name: string;
    isActive: boolean;
  }>
> {
  const parsed = UPSERT_BRANCH_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid branch fields.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "branch:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_upsert_branch", {
    p_branch_id: parsed.data.branchId ?? null,
    p_code: parsed.data.code,
    p_name: parsed.data.name,
    p_is_active: parsed.data.isActive,
  });

  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidatePath("/", "layout");
  revalidatePath("/settings");
  return {
    ok: true,
    data: data as {
      branchId: string;
      organizationId: string;
      code: string;
      name: string;
      isActive: boolean;
    },
  };
}

export async function manageMembershipAction(input: {
  targetUserId: string;
  role: UserRole;
  branchIds: string[];
  isActive: boolean;
}): Promise<
  ActionResult<{
    membershipId: string;
    organizationId: string;
    targetUserId: string;
    role: UserRole;
    isActive: boolean;
    branchIds: string[];
  }>
> {
  const parsed = MANAGE_MEMBERSHIP_SCHEMA.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: parsed.error.issues[0]?.message ?? "Invalid membership update.",
      },
    };
  }

  const auth = await requireAuthorizedContext({ capability: "membership:manage" });
  if (!auth.ok) return auth;

  const { data, error } = await auth.supabase.rpc("fn_manage_membership", {
    p_target_user_id: parsed.data.targetUserId,
    p_role: parsed.data.role,
    p_branch_ids: parsed.data.branchIds,
    p_is_active: parsed.data.isActive,
  });

  if (error) {
    return { ok: false, error: mapSupabaseRpcError(error) };
  }

  revalidatePath("/", "layout");
  revalidatePath("/settings");
  return {
    ok: true,
    data: data as {
      membershipId: string;
      organizationId: string;
      targetUserId: string;
      role: UserRole;
      isActive: boolean;
      branchIds: string[];
    },
  };
}
