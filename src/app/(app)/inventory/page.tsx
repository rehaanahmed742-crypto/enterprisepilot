import { randomUUID } from "node:crypto";
import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { InventoryWorkspace } from "@/components/inventory/inventory-workspace";
import { requireRouteAccess } from "@/lib/auth/context";
import { hasCapability } from "@/lib/auth/permissions";
import {
  listInventoryCatalogAndStock,
  listStockMovements,
} from "@/lib/services/inventory";

export const dynamic = "force-dynamic";

interface InventorySearchParams {
  q?: string | string[];
  category?: string | string[];
  status?: string | string[];
  lowStock?: string | string[];
  page?: string | string[];
}

function singleParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? "") : (val ?? "");
}

export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<InventorySearchParams>;
}) {
  const access = await requireRouteAccess("/inventory");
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
        routeLabel="Inventory"
        role={access.context.role}
        requiredSummary="Inventory visibility requires an active workspace role."
      />
    );
  }

  const sp = await searchParams;
  const search = singleParam(sp.q);
  const category = singleParam(sp.category);
  const rawStatus = singleParam(sp.status);
  const status: "active" | "archived" | "all" =
    rawStatus === "archived" || rawStatus === "all" ? rawStatus : "active";
  const lowStockOnly =
    singleParam(sp.lowStock) === "1" || singleParam(sp.lowStock) === "true";
  const parsedPage = Number.parseInt(singleParam(sp.page), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;

  const ctx = access.context;
  const canManageCatalog = hasCapability(ctx.role, "catalog:manage");
  const canAdjustStock = hasCapability(ctx.role, "inventory:adjust");

  const [catalog, movements, activeProductRows] = await Promise.all([
    listInventoryCatalogAndStock(access.supabase, ctx, {
      search,
      category,
      status,
      lowStockOnly,
      page,
      pageSize: 20,
    }),
    listStockMovements(access.supabase, ctx, {
      page: 1,
      pageSize: 20,
    }),
    access.supabase
      .from("products")
      .select("id, sku, name, unit_price_minor, reorder_threshold")
      .eq("organization_id", ctx.organization.id)
      .eq("is_active", true)
      .order("sku", { ascending: true })
      .limit(200),
  ]);

  const allActiveProducts = (activeProductRows.data ?? []).map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    unitPriceMinor: p.unit_price_minor,
    reorderThreshold: p.reorder_threshold,
  }));

  return (
    <InventoryWorkspace
      currencyCode={ctx.organization.currencyCode}
      currencyMinorUnits={ctx.organization.currencyMinorUnits}
      activeBranchId={ctx.activeBranchId}
      authorizedBranches={ctx.eligibleBranches}
      allActiveProducts={allActiveProducts}
      catalog={catalog}
      movements={movements}
      canManageCatalog={canManageCatalog}
      canAdjustStock={canAdjustStock}
      initialIdempotencyKey={randomUUID()}
      initialFilters={{
        search,
        category,
        status,
        lowStockOnly,
      }}
    />
  );
}
