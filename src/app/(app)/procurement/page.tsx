import { randomUUID } from "node:crypto";
import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { ProcurementWorkspace } from "@/components/procurement/procurement-workspace";
import { requireRouteAccess } from "@/lib/auth/context";
import { hasCapability } from "@/lib/auth/permissions";
import { listProcurementWorkspace } from "@/lib/services/procurement";
import { PURCHASE_ORDER_STATUSES, type PurchaseOrderStatus } from "@/types/database";

export const dynamic = "force-dynamic";

interface ProcurementSearchParams {
  page?: string | string[];
  status?: string | string[];
}

function singleParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? "") : (val ?? "");
}

function parseStatusFilter(raw: string): PurchaseOrderStatus | "ALL" {
  const normalized = raw.trim().toUpperCase();
  if ((PURCHASE_ORDER_STATUSES as readonly string[]).includes(normalized)) {
    return normalized as PurchaseOrderStatus;
  }
  return "ALL";
}

export default async function ProcurementPage(
  props: {
    searchParams?: Promise<ProcurementSearchParams>;
  } = {},
) {
  const access = await requireRouteAccess("/procurement");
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
        routeLabel="Procurement"
        role={access.context.role}
        requiredSummary="Supplier, purchase order, and goods receipt management is restricted to Organization Admin, Procurement Manager, Branch Manager, and Read-Only Analyst roles."
      />
    );
  }

  const sp = props.searchParams ? await props.searchParams : {};
  const parsedPage = Number.parseInt(singleParam(sp.page), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const statusFilter = parseStatusFilter(singleParam(sp.status));

  const ctx = access.context;
  const data = await listProcurementWorkspace(access.supabase, ctx, {
    statusFilter,
    page,
  });

  return (
    <ProcurementWorkspace
      data={data}
      currencyCode={ctx.organization.currencyCode}
      currencyMinorUnits={ctx.organization.currencyMinorUnits}
      canManage={hasCapability(ctx.role, "procurement:manage")}
      canReceive={hasCapability(ctx.role, "procurement:goods_receipt")}
      initialReceiptIdempotencyKey={randomUUID()}
      statusFilter={statusFilter}
    />
  );
}
