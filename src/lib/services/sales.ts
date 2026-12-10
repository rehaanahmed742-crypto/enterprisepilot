import type { SupabaseClient } from "@supabase/supabase-js";
import { hasAuthorizedBranch } from "@/lib/auth/permissions";
import { MAX_MINOR_UNITS } from "@/lib/money";
import { resolveScopedBranchIds } from "@/lib/services/inventory";
import type { AuthorizedContext, BranchSummary, Database } from "@/types/database";

export interface SaleItemView {
  id: string;
  productId: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  returnedQty: number;
  remainingEligibleQty: number;
}

export interface SaleView {
  id: string;
  branchId: string;
  branchCode: string;
  branchName: string;
  status: "COMPLETED";
  currencyCode: string;
  currencyMinorUnits: number;
  totalMinor: number;
  createdBy: string;
  actorLabel: string;
  completedAt: string;
  items: SaleItemView[];
}

export interface ReturnItemView {
  id: string;
  saleItemId: string;
  productId: string;
  sku: string;
  productName: string;
  quantity: number;
  condition: "RESTOCKABLE" | "NON_RESTOCKABLE";
  unitPriceMinor: number;
  refundAmountMinor: number;
}

export interface ReturnView {
  id: string;
  branchId: string;
  branchCode: string;
  branchName: string;
  originalSaleId: string;
  status: "COMPLETED";
  totalRefundMinor: number;
  reason: string;
  createdBy: string;
  actorLabel: string;
  completedAt: string;
  items: ReturnItemView[];
}

export interface SalesHistoryResult {
  sales: SaleView[];
  returns: ReturnView[];
  totalSalesCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface SalesProductOption {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  unitPriceMinor: number;
  branchAvailableByBranchId: Record<string, number>;
}

/**
 * Computes a deterministic integer-only checkout total in minor units, returning
 * null if any line contains invalid quantities or overflows JS safe integers.
 */
export function calculateSalePreviewMinor(
  items: ReadonlyArray<{ unitPriceMinor: number; quantity: number }>,
): number | null {
  let total = 0;
  for (const item of items) {
    if (
      !Number.isInteger(item.unitPriceMinor) ||
      item.unitPriceMinor < 0 ||
      item.unitPriceMinor > MAX_MINOR_UNITS ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 1_000_000_000
    ) {
      return null;
    }
    const line = item.unitPriceMinor * item.quantity;
    if (!Number.isSafeInteger(line) || line > MAX_MINOR_UNITS) {
      return null;
    }
    if (!Number.isSafeInteger(total + line) || total + line > MAX_MINOR_UNITS) {
      return null;
    }
    total += line;
  }
  return total;
}

function buildBranchMap(branches: readonly BranchSummary[]): Map<string, BranchSummary> {
  return new Map(branches.map((branch) => [branch.id, branch]));
}

export async function listCheckoutProductOptions(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  requestedBranchId?: string | null,
): Promise<SalesProductOption[]> {
  const scopedBranchIds = resolveScopedBranchIds(ctx, requestedBranchId);
  const [{ data: products, error: prodErr }, { data: stockRows, error: stockErr }] =
    await Promise.all([
      supabase
        .from("products")
        .select("id, sku, name, category, unit_price_minor")
        .eq("organization_id", ctx.organization.id)
        .eq("is_active", true)
        .order("sku", { ascending: true })
        .limit(300),
      scopedBranchIds.length > 0
        ? supabase
            .from("branch_stock")
            .select("branch_id, product_id, available_qty")
            .eq("organization_id", ctx.organization.id)
            .in("branch_id", scopedBranchIds)
        : Promise.resolve({
            data: [] as Array<{
              branch_id: string;
              product_id: string;
              available_qty: number;
            }>,
            error: null,
          }),
    ]);

  if (prodErr) {
    throw new Error(`Failed loading active SKUs for checkout: ${prodErr.message}`);
  }
  if (stockErr) {
    throw new Error(`Failed loading branch stock for checkout: ${stockErr.message}`);
  }

  const stockByProduct = new Map<string, Record<string, number>>();
  for (const row of stockRows ?? []) {
    const map = stockByProduct.get(row.product_id) ?? {};
    map[row.branch_id] = row.available_qty;
    stockByProduct.set(row.product_id, map);
  }

  return (products ?? []).map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    category: p.category,
    unitPriceMinor: p.unit_price_minor,
    branchAvailableByBranchId: stockByProduct.get(p.id) ?? {},
  }));
}

export async function listSalesAndReturns(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  params: {
    branchId?: string | null;
    page?: number;
    pageSize?: number;
  } = {},
): Promise<SalesHistoryResult> {
  const pageSize = Math.min(Math.max(Math.trunc(params.pageSize ?? 15), 1), 100);
  const requestedPage = Math.max(Math.trunc(params.page ?? 1), 1);
  const scopedBranchIds = resolveScopedBranchIds(ctx, params.branchId);
  const branchMap = buildBranchMap(ctx.eligibleBranches);

  if (scopedBranchIds.length === 0) {
    return {
      sales: [],
      returns: [],
      totalSalesCount: 0,
      page: 1,
      pageSize,
      totalPages: 1,
    };
  }

  const from = (requestedPage - 1) * pageSize;
  const to = from + pageSize - 1;

  const [
    { data: saleRows, count: salesCount, error: salesErr },
    { data: returnRows, error: returnsErr },
  ] = await Promise.all([
    supabase
      .from("sales")
      .select(
        "id, branch_id, status, currency_code, currency_minor_units, total_minor, created_by, completed_at",
        { count: "exact" },
      )
      .eq("organization_id", ctx.organization.id)
      .in("branch_id", scopedBranchIds)
      .order("completed_at", { ascending: false })
      .range(from, to),
    supabase
      .from("returns")
      .select(
        "id, branch_id, original_sale_id, status, total_refund_minor, reason, created_by, completed_at",
      )
      .eq("organization_id", ctx.organization.id)
      .in("branch_id", scopedBranchIds)
      .order("completed_at", { ascending: false })
      .limit(25),
  ]);

  if (salesErr) {
    throw new Error(`Failed loading sales history: ${salesErr.message}`);
  }
  if (returnsErr) {
    throw new Error(`Failed loading returns history: ${returnsErr.message}`);
  }

  const salesList = saleRows ?? [];
  const returnsList = returnRows ?? [];
  const saleIds = salesList.map((s) => s.id);
  const returnIds = returnsList.map((r) => r.id);

  const [
    { data: saleItemRows, error: saleItemsErr },
    { data: recentReturnItemRows, error: recentRetItemsErr },
  ] = await Promise.all([
    saleIds.length > 0
      ? supabase
          .from("sale_items")
          .select("id, sale_id, product_id, quantity, unit_price_minor, line_total_minor")
          .eq("organization_id", ctx.organization.id)
          .in("sale_id", saleIds)
      : Promise.resolve({
          data: [] as Array<{
            id: string;
            sale_id: string;
            product_id: string;
            quantity: number;
            unit_price_minor: number;
            line_total_minor: number;
          }>,
          error: null,
        }),
    returnIds.length > 0
      ? supabase
          .from("return_items")
          .select(
            "id, return_id, sale_item_id, product_id, quantity, condition, unit_price_minor, refund_amount_minor",
          )
          .eq("organization_id", ctx.organization.id)
          .in("return_id", returnIds)
      : Promise.resolve({
          data: [] as Array<{
            id: string;
            return_id: string;
            sale_item_id: string;
            product_id: string;
            quantity: number;
            condition: "RESTOCKABLE" | "NON_RESTOCKABLE";
            unit_price_minor: number;
            refund_amount_minor: number;
          }>,
          error: null,
        }),
  ]);

  if (saleItemsErr) {
    throw new Error(`Failed loading sale line items: ${saleItemsErr.message}`);
  }
  if (recentRetItemsErr) {
    throw new Error(`Failed loading return line items: ${recentRetItemsErr.message}`);
  }

  const saleItemIds = (saleItemRows ?? []).map((item) => item.id);
  const { data: priorReturnItemsForSales, error: priorRetErr } =
    saleItemIds.length > 0
      ? await supabase
          .from("return_items")
          .select("sale_item_id, quantity")
          .eq("organization_id", ctx.organization.id)
          .in("sale_item_id", saleItemIds)
      : { data: [] as Array<{ sale_item_id: string; quantity: number }>, error: null };

  if (priorRetErr) {
    throw new Error(`Failed calculating returned quantities: ${priorRetErr.message}`);
  }

  const returnedQtyBySaleItem = new Map<string, number>();
  for (const rItem of priorReturnItemsForSales ?? []) {
    returnedQtyBySaleItem.set(
      rItem.sale_item_id,
      (returnedQtyBySaleItem.get(rItem.sale_item_id) ?? 0) + rItem.quantity,
    );
  }

  const productIds = Array.from(
    new Set([
      ...(saleItemRows ?? []).map((i) => i.product_id),
      ...(recentReturnItemRows ?? []).map((i) => i.product_id),
    ]),
  );
  const actorIds = Array.from(
    new Set([
      ...salesList.map((s) => s.created_by),
      ...returnsList.map((r) => r.created_by),
    ]),
  );

  const [{ data: products, error: productsErr }, { data: actors, error: actorsErr }] =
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

  if (productsErr) {
    throw new Error(`Failed loading product labels for sales: ${productsErr.message}`);
  }
  if (actorsErr) {
    throw new Error(`Failed loading actor labels for sales: ${actorsErr.message}`);
  }

  const productMap = new Map((products ?? []).map((p) => [p.id, p]));
  const actorMap = new Map(
    (actors ?? []).map((a) => [
      a.id,
      a.full_name?.trim() ? `${a.full_name.trim()} (${a.email})` : a.email,
    ]),
  );

  const itemsBySaleId = new Map<string, SaleItemView[]>();
  for (const item of saleItemRows ?? []) {
    const prod = productMap.get(item.product_id);
    const returnedQty = returnedQtyBySaleItem.get(item.id) ?? 0;
    const view: SaleItemView = {
      id: item.id,
      productId: item.product_id,
      sku: prod?.sku ?? "SKU",
      productName: prod?.name ?? "Product",
      quantity: item.quantity,
      unitPriceMinor: item.unit_price_minor,
      lineTotalMinor: item.line_total_minor,
      returnedQty,
      remainingEligibleQty: Math.max(0, item.quantity - returnedQty),
    };
    const arr = itemsBySaleId.get(item.sale_id) ?? [];
    arr.push(view);
    itemsBySaleId.set(item.sale_id, arr);
  }

  const itemsByReturnId = new Map<string, ReturnItemView[]>();
  for (const item of recentReturnItemRows ?? []) {
    const prod = productMap.get(item.product_id);
    const view: ReturnItemView = {
      id: item.id,
      saleItemId: item.sale_item_id,
      productId: item.product_id,
      sku: prod?.sku ?? "SKU",
      productName: prod?.name ?? "Product",
      quantity: item.quantity,
      condition: item.condition,
      unitPriceMinor: item.unit_price_minor,
      refundAmountMinor: item.refund_amount_minor,
    };
    const arr = itemsByReturnId.get(item.return_id) ?? [];
    arr.push(view);
    itemsByReturnId.set(item.return_id, arr);
  }

  const totalSalesCount = salesCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalSalesCount / pageSize));

  return {
    sales: salesList
      .filter(
        (s) =>
          hasAuthorizedBranch(ctx, s.branch_id) || scopedBranchIds.includes(s.branch_id),
      )
      .map((s) => {
        const br = branchMap.get(s.branch_id);
        return {
          id: s.id,
          branchId: s.branch_id,
          branchCode: br?.code ?? "BRANCH",
          branchName: br?.name ?? "Branch",
          status: s.status,
          currencyCode: s.currency_code,
          currencyMinorUnits: s.currency_minor_units,
          totalMinor: s.total_minor,
          createdBy: s.created_by,
          actorLabel: actorMap.get(s.created_by) ?? s.created_by,
          completedAt: s.completed_at,
          items: itemsBySaleId.get(s.id) ?? [],
        };
      }),
    returns: returnsList.map((r) => {
      const br = branchMap.get(r.branch_id);
      return {
        id: r.id,
        branchId: r.branch_id,
        branchCode: br?.code ?? "BRANCH",
        branchName: br?.name ?? "Branch",
        originalSaleId: r.original_sale_id,
        status: r.status,
        totalRefundMinor: r.total_refund_minor,
        reason: r.reason,
        createdBy: r.created_by,
        actorLabel: actorMap.get(r.created_by) ?? r.created_by,
        completedAt: r.completed_at,
        items: itemsByReturnId.get(r.id) ?? [],
      };
    }),
    totalSalesCount,
    page: Math.min(requestedPage, totalPages),
    pageSize,
    totalPages,
  };
}
