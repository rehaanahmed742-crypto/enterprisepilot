import type { SupabaseClient } from "@supabase/supabase-js";
import { hasAuthorizedBranch, isOrgWideRole } from "@/lib/auth/permissions";
import type { AuthorizedContext, BranchSummary, Database } from "@/types/database";

export interface BranchStockBreakdown {
  branchId: string;
  branchCode: string;
  branchName: string;
  isBranchActive: boolean;
  availableQty: number;
  inTransitQty: number;
  isLowStock: boolean;
}

export interface InventoryProductView {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: string | null;
  unitPriceMinor: number;
  reorderThreshold: number;
  isActive: boolean;
  archivedAt: string | null;
  version: number;
  updatedAt: string;
  totalAvailableQty: number;
  totalInTransitQty: number;
  isLowStock: boolean;
  branchBalances: BranchStockBreakdown[];
}

export interface InventoryCatalogResult {
  items: InventoryProductView[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  categories: string[];
  summary: {
    activeSkuCount: number;
    archivedSkuCount: number;
    totalAvailableQty: number;
    totalInTransitQty: number;
    lowStockSkuCount: number;
  };
}

export interface StockMovementView {
  id: string;
  branchId: string;
  branchCode: string;
  branchName: string;
  productId: string;
  sku: string;
  productName: string;
  availableDelta: number;
  inTransitDelta: number;
  reasonCode: string;
  sourceType: string;
  sourceId: string;
  reversesLedgerEntryId: string | null;
  actorId: string;
  actorLabel: string;
  notes: string | null;
  createdAt: string;
}

export interface StockMovementsResult {
  items: StockMovementView[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export function sanitizeSearchPattern(input: string): string {
  return input
    .trim()
    .slice(0, 80)
    .replaceAll("\\", "")
    .replaceAll("%", "")
    .replaceAll("_", "")
    .replaceAll(",", " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function resolveScopedBranchIds(
  ctx: AuthorizedContext,
  requestedBranchId?: string | null,
): string[] {
  if (requestedBranchId && requestedBranchId !== "all") {
    if (hasAuthorizedBranch(ctx, requestedBranchId)) {
      return [requestedBranchId];
    }
    return [];
  }

  if (ctx.activeBranchId !== "all" && hasAuthorizedBranch(ctx, ctx.activeBranchId)) {
    return [ctx.activeBranchId];
  }

  if (isOrgWideRole(ctx.role)) {
    return ctx.eligibleBranches.filter((b) => b.isActive).map((b) => b.id);
  }

  return ctx.eligibleBranches
    .filter((b) => b.isActive && ctx.assignedBranchIds.includes(b.id))
    .map((b) => b.id);
}

function buildBranchMap(branches: readonly BranchSummary[]): Map<string, BranchSummary> {
  return new Map(branches.map((branch) => [branch.id, branch]));
}

export async function listInventoryCatalogAndStock(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  params: {
    search?: string;
    category?: string;
    status?: "active" | "archived" | "all";
    lowStockOnly?: boolean;
    branchId?: string | null;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<InventoryCatalogResult> {
  const pageSize = Math.min(Math.max(Math.trunc(params.pageSize ?? 20), 1), 100);
  const requestedPage = Math.max(Math.trunc(params.page ?? 1), 1);
  const status = params.status ?? "active";
  const lowStockOnly = Boolean(params.lowStockOnly);
  const cleanSearch = sanitizeSearchPattern(params.search ?? "");
  const cleanCategory = (params.category ?? "").trim().slice(0, 80);

  const scopedBranchIds = resolveScopedBranchIds(ctx, params.branchId);
  const branchMap = buildBranchMap(ctx.eligibleBranches);
  const scopedBranches = scopedBranchIds
    .map((id) => branchMap.get(id))
    .filter((b): b is BranchSummary => Boolean(b));

  // Fetch lightweight org summary + categories across up to 500 SKUs and authorized balances.
  const [
    { data: allProducts, error: allProductsError },
    { data: allStock, error: allStockError },
  ] = await Promise.all([
    supabase
      .from("products")
      .select("id, category, reorder_threshold, is_active")
      .eq("organization_id", ctx.organization.id)
      .order("sku", { ascending: true })
      .limit(500),
    scopedBranchIds.length > 0
      ? supabase
          .from("branch_stock")
          .select("product_id, branch_id, available_qty, in_transit_qty")
          .eq("organization_id", ctx.organization.id)
          .in("branch_id", scopedBranchIds)
      : Promise.resolve({
          data: [] as Array<{
            product_id: string;
            branch_id: string;
            available_qty: number;
            in_transit_qty: number;
          }>,
          error: null,
        }),
  ]);
  if (allProductsError) {
    throw new Error(
      `Failed loading inventory catalog summary: ${allProductsError.message}`,
    );
  }
  if (allStockError) {
    throw new Error(`Failed loading branch stock balances: ${allStockError.message}`);
  }

  const categoriesSet = new Set<string>();
  let activeSkuCount = 0;
  let archivedSkuCount = 0;
  for (const row of allProducts ?? []) {
    if (row.is_active) activeSkuCount += 1;
    else archivedSkuCount += 1;
    if (row.category && row.category.trim()) {
      categoriesSet.add(row.category.trim());
    }
  }

  const stockLookup = new Map<string, { availableQty: number; inTransitQty: number }>();
  let totalAvailableQty = 0;
  let totalInTransitQty = 0;
  for (const row of allStock ?? []) {
    stockLookup.set(`${row.product_id}:${row.branch_id}`, {
      availableQty: row.available_qty,
      inTransitQty: row.in_transit_qty,
    });
    totalAvailableQty += row.available_qty;
    totalInTransitQty += row.in_transit_qty;
  }

  let lowStockSkuCount = 0;
  const lowStockProductIds = new Set<string>();
  for (const product of allProducts ?? []) {
    if (!product.is_active) continue;
    const isLow = scopedBranches.some((branch) => {
      const stock = stockLookup.get(`${product.id}:${branch.id}`);
      const avail = stock?.availableQty ?? 0;
      return avail <= product.reorder_threshold;
    });
    if (isLow) {
      lowStockSkuCount += 1;
      lowStockProductIds.add(product.id);
    }
  }

  let query = supabase
    .from("products")
    .select(
      "id, sku, name, description, category, unit_price_minor, reorder_threshold, is_active, archived_at, version, updated_at",
      { count: "exact" },
    )
    .eq("organization_id", ctx.organization.id);

  if (status === "active") {
    query = query.eq("is_active", true);
  } else if (status === "archived") {
    query = query.eq("is_active", false);
  }

  if (cleanCategory) {
    query = query.eq("category", cleanCategory);
  }

  if (cleanSearch) {
    query = query.or(
      `sku.ilike.%${cleanSearch}%,name.ilike.%${cleanSearch}%,category.ilike.%${cleanSearch}%`,
    );
  }

  if (lowStockOnly) {
    if (lowStockProductIds.size === 0) {
      return {
        items: [],
        totalCount: 0,
        page: 1,
        pageSize,
        totalPages: 1,
        categories: Array.from(categoriesSet).sort(),
        summary: {
          activeSkuCount,
          archivedSkuCount,
          totalAvailableQty,
          totalInTransitQty,
          lowStockSkuCount,
        },
      };
    }
    query = query.in("id", Array.from(lowStockProductIds));
  }

  const from = (requestedPage - 1) * pageSize;
  const to = from + pageSize - 1;

  const {
    data: pageRows,
    count,
    error: pageError,
  } = await query
    .order("is_active", { ascending: false })
    .order("sku", { ascending: true })
    .range(from, to);
  if (pageError) {
    throw new Error(`Failed loading inventory products: ${pageError.message}`);
  }

  const totalCount = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const items: InventoryProductView[] = (pageRows ?? []).map((product) => {
    const branchBalances: BranchStockBreakdown[] = scopedBranches.map((branch) => {
      const bal = stockLookup.get(`${product.id}:${branch.id}`);
      const availableQty = bal?.availableQty ?? 0;
      const inTransitQty = bal?.inTransitQty ?? 0;
      return {
        branchId: branch.id,
        branchCode: branch.code,
        branchName: branch.name,
        isBranchActive: branch.isActive,
        availableQty,
        inTransitQty,
        isLowStock: product.is_active && availableQty <= product.reorder_threshold,
      };
    });

    const sumAvail = branchBalances.reduce((acc, b) => acc + b.availableQty, 0);
    const sumTransit = branchBalances.reduce((acc, b) => acc + b.inTransitQty, 0);

    return {
      id: product.id,
      sku: product.sku,
      name: product.name,
      description: product.description,
      category: product.category,
      unitPriceMinor: product.unit_price_minor,
      reorderThreshold: product.reorder_threshold,
      isActive: product.is_active,
      archivedAt: product.archived_at,
      version: product.version,
      updatedAt: product.updated_at,
      totalAvailableQty: sumAvail,
      totalInTransitQty: sumTransit,
      isLowStock: branchBalances.some((b) => b.isLowStock),
      branchBalances,
    };
  });

  return {
    items,
    totalCount,
    page: Math.min(requestedPage, totalPages),
    pageSize,
    totalPages,
    categories: Array.from(categoriesSet).sort(),
    summary: {
      activeSkuCount,
      archivedSkuCount,
      totalAvailableQty,
      totalInTransitQty,
      lowStockSkuCount,
    },
  };
}

export async function listStockMovements(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  params: {
    branchId?: string | null;
    productId?: string | null;
    reasonCode?: string | null;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<StockMovementsResult> {
  const pageSize = Math.min(Math.max(Math.trunc(params.pageSize ?? 15), 1), 100);
  const page = Math.max(Math.trunc(params.page ?? 1), 1);
  const scopedBranchIds = resolveScopedBranchIds(ctx, params.branchId);
  const branchMap = buildBranchMap(ctx.eligibleBranches);

  if (scopedBranchIds.length === 0) {
    return { items: [], totalCount: 0, page: 1, pageSize, totalPages: 1 };
  }

  let query = supabase
    .from("stock_ledger")
    .select(
      "id, branch_id, product_id, available_delta, in_transit_delta, reason_code, source_type, source_id, reverses_ledger_entry_id, actor_id, notes, created_at",
      { count: "exact" },
    )
    .eq("organization_id", ctx.organization.id)
    .in("branch_id", scopedBranchIds);

  if (params.productId) {
    query = query.eq("product_id", params.productId);
  }
  if (params.reasonCode) {
    query = query.eq("reason_code", params.reasonCode);
  }

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const {
    data: rows,
    count,
    error: rowsError,
  } = await query.order("created_at", { ascending: false }).range(from, to);
  if (rowsError) {
    throw new Error(`Failed loading stock ledger: ${rowsError.message}`);
  }

  const ledgerRows = rows ?? [];
  const productIds = Array.from(new Set(ledgerRows.map((r) => r.product_id)));
  const actorIds = Array.from(new Set(ledgerRows.map((r) => r.actor_id)));

  const [{ data: products, error: productsError }, { data: actors, error: actorsError }] =
    await Promise.all([
      productIds.length > 0
        ? supabase
            .from("products")
            .select("id, sku, name")
            .eq("organization_id", ctx.organization.id)
            .in("id", productIds)
        : Promise.resolve({
            data: [] as Array<{ id: string; sku: string; name: string }>,
            error: null,
          }),
      actorIds.length > 0
        ? supabase.from("user_profiles").select("id, full_name, email").in("id", actorIds)
        : Promise.resolve({
            data: [] as Array<{ id: string; full_name: string | null; email: string }>,
            error: null,
          }),
    ]);
  if (productsError) {
    throw new Error(`Failed resolving ledger product labels: ${productsError.message}`);
  }
  if (actorsError) {
    throw new Error(`Failed resolving ledger actor labels: ${actorsError.message}`);
  }

  const productMap = new Map((products ?? []).map((p) => [p.id, p]));
  const actorMap = new Map(
    (actors ?? []).map((a) => [
      a.id,
      a.full_name?.trim() ? `${a.full_name.trim()} (${a.email})` : a.email,
    ]),
  );

  const totalCount = count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return {
    items: ledgerRows.map((row) => {
      const branch = branchMap.get(row.branch_id);
      const product = productMap.get(row.product_id);
      return {
        id: row.id,
        branchId: row.branch_id,
        branchCode: branch?.code ?? "BRANCH",
        branchName: branch?.name ?? "Branch",
        productId: row.product_id,
        sku: product?.sku ?? "SKU",
        productName: product?.name ?? "Product",
        availableDelta: row.available_delta,
        inTransitDelta: row.in_transit_delta,
        reasonCode: row.reason_code,
        sourceType: row.source_type,
        sourceId: row.source_id,
        reversesLedgerEntryId: row.reverses_ledger_entry_id,
        actorId: row.actor_id,
        actorLabel: actorMap.get(row.actor_id) ?? row.actor_id,
        notes: row.notes,
        createdAt: row.created_at,
      };
    }),
    totalCount,
    page: Math.min(page, totalPages),
    pageSize,
    totalPages,
  };
}
