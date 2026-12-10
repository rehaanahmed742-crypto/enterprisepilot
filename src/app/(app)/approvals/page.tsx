import { randomUUID } from "node:crypto";
import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { ApprovalsWorkspace } from "@/components/approvals/approvals-workspace";
import { requireRouteAccess } from "@/lib/auth/context";
import { hasCapability } from "@/lib/auth/permissions";
import { listProposalsWorkspace } from "@/lib/services/proposals";
import { PROPOSAL_STATUSES, type ProposalStatus } from "@/types/database";

export const dynamic = "force-dynamic";

interface ApprovalsSearchParams {
  page?: string | string[];
  status?: string | string[];
}

function singleParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? "") : (val ?? "");
}

function parseStatusFilter(raw: string): ProposalStatus | "ALL" {
  const normalized = raw.trim().toUpperCase();
  if ((PROPOSAL_STATUSES as readonly string[]).includes(normalized)) {
    return normalized as ProposalStatus;
  }
  return "ALL";
}

export default async function ApprovalsPage(
  props: {
    searchParams?: Promise<ApprovalsSearchParams>;
  } = {},
) {
  const access = await requireRouteAccess("/approvals");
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
        routeLabel="Approvals"
        role={access.context.role}
        requiredSummary="Proposal and approval queues are restricted to Organization Admin, Branch Manager, Procurement Manager, and Read-Only Analyst roles."
      />
    );
  }

  const sp = props.searchParams ? await props.searchParams : {};
  const parsedPage = Number.parseInt(singleParam(sp.page), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const statusFilter = parseStatusFilter(singleParam(sp.status));

  const ctx = access.context;
  const canActTransfer = hasCapability(ctx.role, "proposals:act_transfer");
  const canActPo = hasCapability(ctx.role, "proposals:act_po");

  const workspace = await listProposalsWorkspace(access.supabase, ctx, {
    statusFilter,
    page,
    canActTransfer,
    canActPo,
  });

  return (
    <div className="min-w-0 space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Approvals &amp; Proposals
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          Versioned, hash-bound proposals with four-eyes approval. Execution is idempotent
          and creates at most one internal document per approved proposal.
        </p>
      </header>
      <ApprovalsWorkspace
        workspace={workspace}
        branches={workspace.branches}
        canActTransfer={canActTransfer}
        canActPo={canActPo}
        initialExecutionIdempotencyKey={randomUUID()}
        statusFilter={statusFilter}
        timezone={ctx.organization.timezone}
      />
    </div>
  );
}
