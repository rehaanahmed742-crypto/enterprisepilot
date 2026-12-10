"use server";

import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ACTIVE_BRANCH_COOKIE, requireAuthorizedContext } from "@/lib/auth/context";
import { isOrgWideRole } from "@/lib/auth/permissions";
import { signInErrorMessage } from "@/lib/auth/sign-in-error";
import { isSupabaseConfigured } from "@/lib/supabase/config";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { sanitizeRedirectPath } from "@/lib/validation/redirect";
import type { ActionResult } from "@/types/database";

const SIGN_IN_SCHEMA = z.object({
  // Bootstrap/seed provisioning always stores the auth email lowercased
  // (scripts/bootstrap-admin.mjs, supabase-admin-helpers.mjs). Mirror that here
  // so a mixed-case or padded entry can never fail on case alone.
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.")),
  password: z.string().min(1, "Password is required."),
  next: z.string().optional(),
});

export interface SignInFormState {
  error: string | null;
}

async function shouldUseSecureCookie(): Promise<boolean> {
  const hdrs = await headers();
  const proto = hdrs.get("x-forwarded-proto");
  if (proto) {
    return proto.split(",")[0]?.trim() === "https";
  }
  return process.env.VERCEL === "1";
}

export async function signInAction(
  _prevState: SignInFormState,
  formData: FormData,
): Promise<SignInFormState> {
  if (!isSupabaseConfigured()) {
    return {
      error: "Supabase authentication is not configured for this runtime.",
    };
  }

  const parsed = SIGN_IN_SCHEMA.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: typeof formData.get("next") === "string" ? formData.get("next") : undefined,
  });

  if (!parsed.success) {
    return {
      error:
        parsed.error.issues[0]?.message ?? "Please provide a valid email and password.",
    };
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });

  if (error) {
    return { error: signInErrorMessage(error) };
  }

  const cookieStore = await cookies();
  cookieStore.delete(ACTIVE_BRANCH_COOKIE);
  revalidatePath("/", "layout");

  const safeNext = sanitizeRedirectPath(parsed.data.next);
  redirect(safeNext);
}

export async function signOutAction(): Promise<void> {
  if (isSupabaseConfigured()) {
    const supabase = await createServerSupabaseClient();
    await supabase.auth.signOut({ scope: "local" });
  }

  const cookieStore = await cookies();
  cookieStore.delete(ACTIVE_BRANCH_COOKIE);
  revalidatePath("/", "layout");
  redirect("/login");
}

const BRANCH_SELECTION_SCHEMA = z.union([z.literal("all"), z.uuid()]);

export async function setActiveBranchAction(
  rawBranchId: string,
): Promise<ActionResult<{ activeBranchId: string }>> {
  const parsed = BRANCH_SELECTION_SCHEMA.safeParse(rawBranchId);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "Invalid branch selection identifier.",
      },
    };
  }

  const auth = await requireAuthorizedContext();
  if (!auth.ok) {
    return auth;
  }

  const selection = parsed.data;
  const { context } = auth;

  if (selection === "all") {
    if (!isOrgWideRole(context.role) || context.eligibleBranches.length <= 1) {
      return {
        ok: false,
        error: {
          code: "FORBIDDEN",
          message: "All-branch scope is unavailable for your membership.",
        },
      };
    }
  } else {
    const allowed = context.eligibleBranches.some(
      (branch) => branch.id === selection && branch.isActive,
    );
    if (!allowed) {
      return {
        ok: false,
        error: {
          code: "FORBIDDEN",
          message: "Requested branch is outside your authorized scope.",
        },
      };
    }
  }

  const cookieStore = await cookies();
  const secure = await shouldUseSecureCookie();
  cookieStore.set(ACTIVE_BRANCH_COOKIE, `${context.organization.id}:${selection}`, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure,
    maxAge: 60 * 60 * 24 * 7,
  });

  revalidatePath("/", "layout");
  return {
    ok: true,
    data: {
      activeBranchId: selection,
    },
  };
}
