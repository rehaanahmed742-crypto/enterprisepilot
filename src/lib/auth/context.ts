import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertAuthorizedScope,
  canAccessRoute,
  isBranchScopedRole,
  isOrgWideRole,
  type Capability,
} from "@/lib/auth/permissions";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { sanitizeRedirectPath } from "@/lib/validation/redirect";
import type {
  ActionError,
  AuthorizedContext,
  BranchSummary,
  Database,
} from "@/types/database";

export const ACTIVE_BRANCH_COOKIE = "ep_active_branch";

export type WorkspaceAuthState =
  | {
      status: "setup_required";
      missingKeys: Array<"NEXT_PUBLIC_SUPABASE_URL" | "NEXT_PUBLIC_SUPABASE_ANON_KEY">;
      privilegedKeyRejected?: boolean;
    }
  | {
      status: "unauthenticated";
      hadAuthCookies: boolean;
    }
  | {
      status: "access_denied";
      user: {
        id: string;
        email: string;
      };
      reason: "no_membership" | "inactive_membership" | "no_assigned_branches";
    }
  | {
      status: "authorized";
      context: AuthorizedContext;
      supabase: SupabaseClient<Database>;
    };

export function resolveActiveBranchSelection(params: {
  rawCookieValue: string | undefined;
  organizationId: string;
  role: AuthorizedContext["role"];
  eligibleBranches: readonly BranchSummary[];
}): string {
  const { rawCookieValue, organizationId, role, eligibleBranches } = params;
  const orgWide = isOrgWideRole(role);

  if (rawCookieValue) {
    const colonIdx = rawCookieValue.indexOf(":");
    if (colonIdx > 0) {
      const cookieOrgId = rawCookieValue.slice(0, colonIdx);
      const cookieSelection = rawCookieValue.slice(colonIdx + 1);
      if (cookieOrgId === organizationId) {
        if (cookieSelection === "all" && orgWide && eligibleBranches.length > 1) {
          return "all";
        }
        if (eligibleBranches.some((branch) => branch.id === cookieSelection)) {
          return cookieSelection;
        }
      }
    }
  }

  if (orgWide && eligibleBranches.length > 1) {
    return "all";
  }

  return eligibleBranches[0]?.id ?? "all";
}

export async function resolveWorkspaceAuthState(): Promise<WorkspaceAuthState> {
  const config = getPublicSupabaseConfig();
  if (!config.configured) {
    return {
      status: "setup_required",
      missingKeys: config.missingKeys,
      ...(config.privilegedKeyRejected ? { privilegedKeyRejected: true } : {}),
    };
  }

  const cookieStore = await cookies();
  const hadAuthCookies = cookieStore
    .getAll()
    .some((cookie) => cookie.name.startsWith("sb-"));

  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return {
      status: "unauthenticated",
      hadAuthCookies,
    };
  }

  const { data: membership, error: membershipError } = await supabase
    .from("organization_memberships")
    .select("id, organization_id, role, is_active")
    .eq("user_id", user.id)
    .maybeSingle();

  if (membershipError || !membership) {
    return {
      status: "access_denied",
      user: {
        id: user.id,
        email: user.email ?? "",
      },
      reason: "no_membership",
    };
  }

  if (!membership.is_active) {
    return {
      status: "access_denied",
      user: {
        id: user.id,
        email: user.email ?? "",
      },
      reason: "inactive_membership",
    };
  }

  const [orgRes, profileRes, branchesRes, assignmentsRes] = await Promise.all([
    supabase
      .from("organizations")
      .select("id, name, slug, currency_code, currency_minor_units, timezone")
      .eq("id", membership.organization_id)
      .single(),
    supabase
      .from("user_profiles")
      .select("id, email, full_name")
      .eq("id", user.id)
      .maybeSingle(),
    supabase
      .from("branches")
      .select("id, organization_id, code, name, is_active")
      .eq("organization_id", membership.organization_id)
      .eq("is_active", true)
      .order("code", { ascending: true }),
    supabase
      .from("member_branch_assignments")
      .select("branch_id")
      .eq("organization_id", membership.organization_id)
      .eq("membership_id", membership.id),
  ]);

  if (orgRes.error || !orgRes.data) {
    return {
      status: "access_denied",
      user: {
        id: user.id,
        email: user.email ?? "",
      },
      reason: "no_membership",
    };
  }

  const activeBranches: BranchSummary[] = (branchesRes.data ?? []).map((row) => ({
    id: row.id,
    organizationId: row.organization_id,
    code: row.code,
    name: row.name,
    isActive: row.is_active,
  }));

  const assignedBranchIds = (assignmentsRes.data ?? []).map((row) => row.branch_id);
  const assignedSet = new Set(assignedBranchIds);

  const eligibleBranches = isBranchScopedRole(membership.role)
    ? activeBranches.filter((branch) => assignedSet.has(branch.id))
    : activeBranches;

  if (isBranchScopedRole(membership.role) && eligibleBranches.length === 0) {
    return {
      status: "access_denied",
      user: {
        id: user.id,
        email: user.email ?? "",
      },
      reason: "no_assigned_branches",
    };
  }

  const rawBranchCookie = cookieStore.get(ACTIVE_BRANCH_COOKIE)?.value;
  const activeBranchId = resolveActiveBranchSelection({
    rawCookieValue: rawBranchCookie,
    organizationId: orgRes.data.id,
    role: membership.role,
    eligibleBranches,
  });

  const fallbackName =
    (typeof user.user_metadata?.full_name === "string" &&
      user.user_metadata.full_name.trim()) ||
    user.email?.split("@")[0] ||
    "User";

  const context: AuthorizedContext = {
    user: {
      id: user.id,
      email: profileRes.data?.email ?? user.email ?? "",
      fullName: profileRes.data?.full_name ?? fallbackName,
    },
    organization: {
      id: orgRes.data.id,
      name: orgRes.data.name,
      slug: orgRes.data.slug,
      currencyCode: orgRes.data.currency_code,
      currencyMinorUnits: orgRes.data.currency_minor_units,
      timezone: orgRes.data.timezone,
    },
    membershipId: membership.id,
    role: membership.role,
    assignedBranchIds,
    eligibleBranches,
    activeBranchId,
    canSelectAllBranches: isOrgWideRole(membership.role) && eligibleBranches.length > 1,
  };

  return {
    status: "authorized",
    context,
    supabase,
  };
}

/**
 * Deduplicates auth/membership resolution strictly within a single React Server render pass.
 * Server Actions and Route Handlers must call requireAuthorizedContext() directly (uncached).
 */
export const getCachedWorkspaceAuthState = cache(resolveWorkspaceAuthState);

export async function requireAuthorizedContext(requirements?: {
  capability?: Capability;
  organizationId?: string;
  branchId?: string;
}): Promise<
  | { ok: true; context: AuthorizedContext; supabase: SupabaseClient<Database> }
  | { ok: false; error: ActionError }
> {
  const state = await resolveWorkspaceAuthState();

  if (state.status === "setup_required") {
    return {
      ok: false,
      error: {
        code: "UNAUTHENTICATED",
        message: "Supabase authentication is not configured.",
      },
    };
  }

  if (state.status === "unauthenticated") {
    return {
      ok: false,
      error: {
        code: "UNAUTHENTICATED",
        message: state.hadAuthCookies
          ? "Your session has expired. Please sign in again."
          : "Authentication required.",
      },
    };
  }

  if (state.status === "access_denied") {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Active organization membership and branch scope are required.",
      },
    };
  }

  if (requirements) {
    const scopeCheck = assertAuthorizedScope(state.context, requirements);
    if (!scopeCheck.ok) {
      return scopeCheck;
    }
  }

  return {
    ok: true,
    context: state.context,
    supabase: state.supabase,
  };
}

export type RouteAccessResult =
  | {
      allowed: true;
      context: AuthorizedContext;
      supabase: SupabaseClient<Database>;
    }
  | {
      allowed: false;
      reason: "forbidden_role";
      context: AuthorizedContext;
    }
  | {
      allowed: false;
      reason: "no_membership" | "inactive_membership" | "no_assigned_branches";
      userEmail: string;
    };

export async function requireRouteAccess(routePath: string): Promise<RouteAccessResult> {
  const state = await getCachedWorkspaceAuthState();

  if (state.status === "setup_required") {
    const safeNext = sanitizeRedirectPath(routePath);
    redirect(
      safeNext === "/"
        ? "/login?reason=setup_required"
        : `/login?reason=setup_required&next=${encodeURIComponent(safeNext)}`,
    );
  }

  if (state.status === "unauthenticated") {
    const safeNext = sanitizeRedirectPath(routePath);
    const params = new URLSearchParams();
    if (safeNext !== "/") {
      params.set("next", safeNext);
    }
    if (state.hadAuthCookies) {
      params.set("reason", "session_expired");
    }
    const qs = params.toString();
    redirect(qs ? `/login?${qs}` : "/login");
  }

  if (state.status === "access_denied") {
    return {
      allowed: false,
      reason: state.reason,
      userEmail: state.user.email,
    };
  }

  if (!canAccessRoute(state.context.role, routePath)) {
    return {
      allowed: false,
      reason: "forbidden_role",
      context: state.context,
    };
  }

  return {
    allowed: true,
    context: state.context,
    supabase: state.supabase,
  };
}
