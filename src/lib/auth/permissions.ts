import type { ActionError, AuthorizedContext, UserRole } from "@/types/database";

export type Capability =
  | "org:view"
  | "org:manage"
  | "branch:view_all"
  | "branch:view_assigned"
  | "branch:manage"
  | "membership:view_all"
  | "membership:manage"
  | "catalog:view"
  | "catalog:manage"
  | "inventory:view"
  | "inventory:adjust"
  | "sales:view"
  | "sales:mutate"
  | "returns:mutate"
  | "transfers:view"
  | "transfers:request"
  | "transfers:approve_source"
  | "transfers:dispatch_source"
  | "transfers:receive_dest"
  | "transfers:cancel"
  | "procurement:view"
  | "procurement:manage"
  | "procurement:goods_receipt"
  | "reports:view"
  | "reports:export"
  | "ai:qa"
  | "ai:generate_proposals"
  | "proposals:view"
  | "proposals:act_transfer"
  | "proposals:act_po"
  | "audit:view";

const ROLE_CAPABILITIES: Record<UserRole, ReadonlySet<Capability>> = {
  org_admin: new Set<Capability>([
    "org:view",
    "org:manage",
    "branch:view_all",
    "branch:view_assigned",
    "branch:manage",
    "membership:view_all",
    "membership:manage",
    "catalog:view",
    "catalog:manage",
    "inventory:view",
    "inventory:adjust",
    "sales:view",
    "sales:mutate",
    "returns:mutate",
    "transfers:view",
    "transfers:request",
    "transfers:approve_source",
    "transfers:dispatch_source",
    "transfers:receive_dest",
    "transfers:cancel",
    "procurement:view",
    "procurement:manage",
    "procurement:goods_receipt",
    "reports:view",
    "reports:export",
    "ai:qa",
    "ai:generate_proposals",
    "proposals:view",
    "proposals:act_transfer",
    "proposals:act_po",
    "audit:view",
  ]),
  branch_manager: new Set<Capability>([
    "org:view",
    "branch:view_all",
    "branch:view_assigned",
    "catalog:view",
    "inventory:view",
    "inventory:adjust",
    "sales:view",
    "sales:mutate",
    "returns:mutate",
    "transfers:view",
    "transfers:request",
    "transfers:approve_source",
    "transfers:dispatch_source",
    "transfers:receive_dest",
    "transfers:cancel",
    "procurement:view",
    "procurement:goods_receipt",
    "reports:view",
    "reports:export",
    "ai:qa",
    "proposals:view",
    "proposals:act_transfer",
    "audit:view",
  ]),
  procurement_manager: new Set<Capability>([
    "org:view",
    "branch:view_all",
    "branch:view_assigned",
    "catalog:view",
    "catalog:manage",
    "inventory:view",
    "transfers:view",
    "transfers:request",
    "transfers:cancel",
    "procurement:view",
    "procurement:manage",
    "procurement:goods_receipt",
    "reports:view",
    "reports:export",
    "ai:qa",
    "ai:generate_proposals",
    "proposals:view",
    "proposals:act_po",
    "audit:view",
  ]),
  sales_staff: new Set<Capability>([
    "org:view",
    "branch:view_assigned",
    "catalog:view",
    "inventory:view",
    "sales:view",
    "sales:mutate",
    "returns:mutate",
    "ai:qa",
  ]),
  read_only_analyst: new Set<Capability>([
    "org:view",
    "branch:view_all",
    "branch:view_assigned",
    "catalog:view",
    "inventory:view",
    "sales:view",
    "transfers:view",
    "procurement:view",
    "reports:view",
    "reports:export",
    "ai:qa",
    "proposals:view",
    "audit:view",
  ]),
};

const ROUTE_REQUIRED_CAPABILITIES: ReadonlyArray<{
  prefix: string;
  capability: Capability;
}> = [
  { prefix: "/inventory", capability: "inventory:view" },
  { prefix: "/transfers", capability: "transfers:view" },
  { prefix: "/procurement", capability: "procurement:view" },
  { prefix: "/sales", capability: "sales:view" },
  { prefix: "/intelligence", capability: "ai:qa" },
  { prefix: "/approvals", capability: "proposals:view" },
  { prefix: "/activity", capability: "audit:view" },
  { prefix: "/review", capability: "reports:view" },
  { prefix: "/settings", capability: "org:view" },
];

export function isOrgWideRole(role: UserRole): boolean {
  return (
    role === "org_admin" || role === "procurement_manager" || role === "read_only_analyst"
  );
}

export function isBranchScopedRole(role: UserRole): boolean {
  return role === "branch_manager" || role === "sales_staff";
}

export function hasCapability(role: UserRole, capability: Capability): boolean {
  return ROLE_CAPABILITIES[role].has(capability);
}

export function canAccessRoute(role: UserRole, pathname: string): boolean {
  if (pathname === "/") {
    return hasCapability(role, "org:view");
  }
  const match = ROUTE_REQUIRED_CAPABILITIES.find(
    (entry) => pathname === entry.prefix || pathname.startsWith(`${entry.prefix}/`),
  );
  if (!match) {
    return hasCapability(role, "org:view");
  }
  return hasCapability(role, match.capability);
}

export function canManageOrganizationSettings(role: UserRole): boolean {
  return hasCapability(role, "membership:manage") && hasCapability(role, "branch:manage");
}

export function hasAuthorizedBranch(
  context: AuthorizedContext,
  branchId: string,
): boolean {
  if (!branchId || branchId === "all") {
    return false;
  }
  const isEligible = context.eligibleBranches.some(
    (branch) => branch.id === branchId && branch.isActive,
  );
  if (!isEligible) {
    return false;
  }
  if (isOrgWideRole(context.role)) {
    return true;
  }
  return context.assignedBranchIds.includes(branchId);
}

export function assertAuthorizedScope(
  context: AuthorizedContext,
  requirements: {
    capability?: Capability;
    organizationId?: string;
    branchId?: string;
  },
): { ok: true } | { ok: false; error: ActionError } {
  if (
    requirements.organizationId &&
    requirements.organizationId !== context.organization.id
  ) {
    // Never disclose whether an external organization ID exists.
    return {
      ok: false,
      error: {
        code: "NOT_FOUND",
        message: "Requested resource was not found.",
      },
    };
  }

  if (requirements.capability && !hasCapability(context.role, requirements.capability)) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "Your role does not permit this operation.",
      },
    };
  }

  if (requirements.branchId && !hasAuthorizedBranch(context, requirements.branchId)) {
    return {
      ok: false,
      error: {
        code: "FORBIDDEN",
        message: "You do not have access to the requested branch.",
      },
    };
  }

  return { ok: true };
}
