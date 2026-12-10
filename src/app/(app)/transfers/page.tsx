import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { TransfersWorkspace } from "@/components/transfers/transfers-workspace";
import { requireRouteAccess } from "@/lib/auth/context";
import { listTransfersWorkspace } from "@/lib/services/transfers";
import { TRANSFER_STATUSES, type TransferStatus } from "@/types/database";

export const dynamic = "force-dynamic";

interface TransfersSearchParams {
  page?: string | string[];
  status?: string | string[];
}

function singleParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? "") : (val ?? "");
}

function parseStatusFilter(raw: string): TransferStatus | "ALL" {
  const normalized = raw.trim().toUpperCase();
  if ((TRANSFER_STATUSES as readonly string[]).includes(normalized)) {
    return normalized as TransferStatus;
  }
  return "ALL";
}

export default async function TransfersPage(
  props: {
    searchParams?: Promise<TransfersSearchParams>;
  } = {},
) {
  const access = await requireRouteAccess("/transfers");
  if (!access.allowed) {
    if (access.reason !== "forbidden_role") {
      return (
        <WorkspaceAccessDenied
          userEmail={access.userEmail}
          reason={access.reason}
          fullHeight={false}
        />
      );
    }
    return (
      <RouteAccessDenied
        routeLabel="Transfers"
        role={access.context.role}
        requiredSummary="Inter-branch transfers are restricted to Organization Admin, Branch Manager, Procurement Manager, and Read-Only Analyst roles."
      />
    );
  }

  const sp = props.searchParams ? await props.searchParams : {};
  const parsedPage = Number.parseInt(singleParam(sp.page), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const statusFilter = parseStatusFilter(singleParam(sp.status));

  const ctx = access.context;
  const workspace = await listTransfersWorkspace(access.supabase, ctx, {
    statusFilter,
    page,
  });

  const canCreateTransfer =
    ctx.role === "org_admin" ||
    ctx.role === "procurement_manager" ||
    (ctx.role === "branch_manager" &&
      ctx.assignedBranchIds.length > 0 &&
      workspace.allOrgBranches.length >= 2);

  return (
    <TransfersWorkspace
      role={ctx.role}
      userId={ctx.user.id}
      activeBranchId={ctx.activeBranchId}
      assignedBranchIds={ctx.assignedBranchIds}
      allOrgBranches={workspace.allOrgBranches}
      productOptions={workspace.productOptions}
      workspace={workspace}
      statusFilter={statusFilter}
      canCreateTransfer={canCreateTransfer}
    />
  );
}
