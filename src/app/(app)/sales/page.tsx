import { randomUUID } from "node:crypto";
import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { SalesWorkspace } from "@/components/sales/sales-workspace";
import { requireRouteAccess } from "@/lib/auth/context";
import { hasCapability } from "@/lib/auth/permissions";
import {
  listCheckoutProductOptions,
  listSalesAndReturns,
  type SalesProductOption,
} from "@/lib/services/sales";

export const dynamic = "force-dynamic";

interface SalesSearchParams {
  page?: string | string[];
}

function singleParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? "") : (val ?? "");
}

export default async function SalesPage(
  props: {
    searchParams?: Promise<SalesSearchParams>;
  } = {},
) {
  const access = await requireRouteAccess("/sales");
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
        routeLabel="Sales"
        role={access.context.role}
        requiredSummary="Sales visibility requires an active workspace role with sales access."
      />
    );
  }

  const sp = props.searchParams ? await props.searchParams : {};
  const parsedPage = Number.parseInt(singleParam(sp.page), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

  const ctx = access.context;
  const canMutateSales = hasCapability(ctx.role, "sales:mutate");
  const canMutateReturns = hasCapability(ctx.role, "returns:mutate");

  const [productOptions, history] = await Promise.all([
    canMutateSales
      ? listCheckoutProductOptions(access.supabase, ctx)
      : Promise.resolve([] as SalesProductOption[]),
    listSalesAndReturns(access.supabase, ctx, { page }),
  ]);

  return (
    <SalesWorkspace
      currencyCode={ctx.organization.currencyCode}
      currencyMinorUnits={ctx.organization.currencyMinorUnits}
      activeBranchId={ctx.activeBranchId}
      authorizedBranches={ctx.eligibleBranches}
      productOptions={productOptions}
      history={history}
      canMutateSales={canMutateSales}
      canMutateReturns={canMutateReturns}
      initialSaleIdempotencyKey={randomUUID()}
      initialReturnIdempotencyKey={randomUUID()}
    />
  );
}
