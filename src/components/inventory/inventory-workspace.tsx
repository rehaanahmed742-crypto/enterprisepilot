"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Archive,
  ArrowDownUp,
  CheckCircle2,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Truck,
  TriangleAlert,
} from "lucide-react";
import { adjustStockAction, upsertProductAction } from "@/app/actions/inventory";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatMinorDecimal, formatMinorUnits, parseMajorToMinor } from "@/lib/money";
import type {
  InventoryCatalogResult,
  InventoryProductView,
  StockMovementsResult,
} from "@/lib/services/inventory";
import {
  STOCK_REASON_CODES,
  type BranchSummary,
  type StockReasonCode,
} from "@/types/database";

const REASON_LABELS: Record<StockReasonCode, string> = {
  INITIAL_LOAD: "Receiving / Initial Load (+)",
  CYCLE_COUNT: "Cycle Count Adjustment (+/-)",
  DAMAGE_WRITE_OFF: "Damage / Shrinkage Write-Off (-)",
  REVERSAL: "Reversal of Prior Ledger Entry",
};

function generateClientKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ep-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export function InventoryWorkspace({
  currencyCode,
  currencyMinorUnits,
  activeBranchId,
  authorizedBranches,
  allActiveProducts,
  catalog,
  movements,
  canManageCatalog,
  canAdjustStock,
  initialIdempotencyKey,
  initialFilters,
}: {
  currencyCode: string;
  currencyMinorUnits: number;
  activeBranchId: string;
  authorizedBranches: BranchSummary[];
  allActiveProducts: Array<{
    id: string;
    sku: string;
    name: string;
    unitPriceMinor: number;
    reorderThreshold: number;
  }>;
  catalog: InventoryCatalogResult;
  movements: StockMovementsResult;
  canManageCatalog: boolean;
  canAdjustStock: boolean;
  initialIdempotencyKey: string;
  initialFilters: {
    search: string;
    category: string;
    status: "active" | "archived" | "all";
    lowStockOnly: boolean;
  };
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = React.useTransition();

  // Filter state
  const [searchInput, setSearchInput] = React.useState(initialFilters.search);
  const [categoryInput, setCategoryInput] = React.useState(initialFilters.category);
  const [statusInput, setStatusInput] = React.useState<"active" | "archived" | "all">(
    initialFilters.status,
  );
  const [lowStockInput, setLowStockInput] = React.useState(initialFilters.lowStockOnly);

  // Catalog form state
  const [editingProductId, setEditingProductId] = React.useState<string | null>(null);
  const [editingVersion, setEditingVersion] = React.useState<number | null>(null);
  const [sku, setSku] = React.useState("");
  const [name, setName] = React.useState("");
  const [category, setCategory] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [priceText, setPriceText] = React.useState(
    currencyMinorUnits === 0 ? "0" : `0.${"0".repeat(currencyMinorUnits)}`,
  );
  const [reorderThreshold, setReorderThreshold] = React.useState("5");
  const [productActive, setProductActive] = React.useState(true);
  const [catalogFeedback, setCatalogFeedback] = React.useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  // Stock adjustment form state
  const activeOnlyBranches = React.useMemo(
    () => authorizedBranches.filter((b) => b.isActive),
    [authorizedBranches],
  );
  const defaultBranchId =
    activeBranchId !== "all" && activeOnlyBranches.some((b) => b.id === activeBranchId)
      ? activeBranchId
      : (activeOnlyBranches[0]?.id ?? "");

  const [adjBranchId, setAdjBranchId] = React.useState(defaultBranchId);
  const [adjProductId, setAdjProductId] = React.useState(allActiveProducts[0]?.id ?? "");
  const [adjReason, setAdjReason] = React.useState<StockReasonCode>("INITIAL_LOAD");
  const [adjDelta, setAdjDelta] = React.useState("10");
  const [adjNotes, setAdjNotes] = React.useState("");
  const [adjSourceId, setAdjSourceId] = React.useState("");
  // Seeded by the server component so SSR and hydration render the same value.
  const [adjIdemKey, setAdjIdemKey] = React.useState(initialIdempotencyKey);
  const [stockFeedback, setStockFeedback] = React.useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const selectedAdjBranchId = activeOnlyBranches.some((b) => b.id === adjBranchId)
    ? adjBranchId
    : defaultBranchId;
  const selectedAdjProductId = allActiveProducts.some((p) => p.id === adjProductId)
    ? adjProductId
    : (allActiveProducts[0]?.id ?? "");

  function pushFilters(overrides: {
    q?: string;
    category?: string;
    status?: "active" | "archived" | "all";
    lowStock?: boolean;
    page?: number;
  }) {
    const next = new URLSearchParams(searchParams.toString());
    const q = overrides.q ?? searchInput;
    const cat = overrides.category ?? categoryInput;
    const st = overrides.status ?? statusInput;
    const low = overrides.lowStock ?? lowStockInput;
    const page = overrides.page ?? 1;

    if (q.trim()) next.set("q", q.trim());
    else next.delete("q");

    if (cat.trim()) next.set("category", cat.trim());
    else next.delete("category");

    if (st !== "active") next.set("status", st);
    else next.delete("status");

    if (low) next.set("lowStock", "1");
    else next.delete("lowStock");

    if (page > 1) next.set("page", String(page));
    else next.delete("page");

    const qs = next.toString();
    router.push(qs ? `/inventory?${qs}` : "/inventory");
  }

  function resetProductForm() {
    setEditingProductId(null);
    setEditingVersion(null);
    setSku("");
    setName("");
    setCategory("");
    setDescription("");
    setPriceText(currencyMinorUnits === 0 ? "0" : `0.${"0".repeat(currencyMinorUnits)}`);
    setReorderThreshold("5");
    setProductActive(true);
    setCatalogFeedback(null);
  }

  function startEditProduct(product: InventoryProductView) {
    setEditingProductId(product.id);
    setEditingVersion(product.version);
    setSku(product.sku);
    setName(product.name);
    setCategory(product.category ?? "");
    setDescription(product.description ?? "");
    setPriceText(formatMinorDecimal(product.unitPriceMinor, currencyMinorUnits));
    setReorderThreshold(String(product.reorderThreshold));
    setProductActive(product.isActive);
    setCatalogFeedback(null);
  }

  function handleQuickArchiveToggle(product: InventoryProductView) {
    setCatalogFeedback(null);
    startTransition(async () => {
      const res = await upsertProductAction({
        productId: product.id,
        sku: product.sku,
        name: product.name,
        description: product.description,
        category: product.category,
        unitPriceMinor: product.unitPriceMinor,
        reorderThreshold: product.reorderThreshold,
        isActive: !product.isActive,
        expectedVersion: product.version,
      });
      if (!res.ok) {
        setCatalogFeedback({ type: "error", text: res.error.message });
        return;
      }
      setCatalogFeedback({
        type: "ok",
        text: `${res.data.sku} ${res.data.isActive ? "restored to active catalog" : "archived (history preserved)"}.`,
      });
      if (editingProductId === product.id) {
        resetProductForm();
      }
      router.refresh();
    });
  }

  function handleCatalogSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setCatalogFeedback(null);

    const parsedMinor = parseMajorToMinor(priceText, currencyMinorUnits);
    if (parsedMinor === null) {
      setCatalogFeedback({
        type: "error",
        text: `Enter a valid non-negative price with up to ${currencyMinorUnits} decimal places.`,
      });
      return;
    }

    const thresholdNum = Number.parseInt(reorderThreshold, 10);
    if (!Number.isInteger(thresholdNum) || thresholdNum < 0) {
      setCatalogFeedback({
        type: "error",
        text: "Reorder threshold must be a non-negative whole integer.",
      });
      return;
    }

    startTransition(async () => {
      const res = await upsertProductAction({
        productId: editingProductId,
        sku,
        name,
        description: description.trim() || null,
        category: category.trim() || null,
        unitPriceMinor: parsedMinor,
        reorderThreshold: thresholdNum,
        isActive: productActive,
        expectedVersion: editingVersion,
      });

      if (!res.ok) {
        setCatalogFeedback({ type: "error", text: res.error.message });
        return;
      }

      setCatalogFeedback({
        type: "ok",
        text: editingProductId
          ? `Updated SKU ${res.data.sku} (version ${res.data.version}).`
          : `Created SKU ${res.data.sku} (${formatMinorUnits(res.data.unitPriceMinor, currencyMinorUnits, currencyCode)}).`,
      });
      setSku("");
      setName("");
      setCategory("");
      setDescription("");
      setEditingProductId(null);
      setEditingVersion(null);
      setProductActive(true);
      router.refresh();
    });
  }

  function handleAdjustSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setStockFeedback(null);

    const delta = Number.parseInt(adjDelta, 10);
    if (!Number.isInteger(delta) || delta === 0) {
      setStockFeedback({
        type: "error",
        text: "Adjustment quantity must be a non-zero whole integer.",
      });
      return;
    }

    startTransition(async () => {
      const res = await adjustStockAction({
        branchId: selectedAdjBranchId,
        productId: selectedAdjProductId,
        availableDelta: delta,
        reasonCode: adjReason,
        sourceId: adjReason === "REVERSAL" ? adjSourceId.trim() : null,
        idempotencyKey: adjIdemKey.trim() || generateClientKey(),
        notes: adjNotes,
      });

      if (!res.ok) {
        setStockFeedback({ type: "error", text: res.error.message });
        return;
      }

      setStockFeedback({
        type: "ok",
        text: `Recorded ledger entry ${res.data.ledgerEntryId.slice(0, 8)}... Available balance is now ${res.data.availableQty} (in-transit ${res.data.inTransitQty}).`,
      });
      setAdjNotes("");
      setAdjSourceId("");
      setAdjIdemKey(generateClientKey());
      router.refresh();
    });
  }

  function prefillAdjustmentForProduct(productId: string) {
    setAdjProductId(productId);
    setAdjReason("INITIAL_LOAD");
    setAdjDelta("10");
    setAdjSourceId("");
    setStockFeedback(null);
  }

  function prefillReversal(movement: StockMovementsResult["items"][number]) {
    if (!canAdjustStock || movement.availableDelta === 0) return;
    setAdjBranchId(movement.branchId);
    setAdjProductId(movement.productId);
    setAdjReason("REVERSAL");
    setAdjDelta(String(-movement.availableDelta));
    setAdjSourceId(movement.id);
    setAdjNotes(`Reversal of ${movement.reasonCode} entry ${movement.id.slice(0, 8)}`);
    setStockFeedback(null);
  }

  const parsedPricePreview = parseMajorToMinor(priceText, currencyMinorUnits);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Inventory &amp; Catalog Control
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Organization-unique SKUs, authorized branch stock balances, receiving,
            controlled adjustments, and append-only ledger history.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">
            {activeBranchId === "all"
              ? `Viewing ${authorizedBranches.filter((b) => b.isActive).length} authorized branches`
              : (() => {
                  const active = authorizedBranches.find((b) => b.id === activeBranchId);
                  return active
                    ? `Scoped to ${active.code} · ${active.name}`
                    : "Scoped branch";
                })()}
          </Badge>
          {canManageCatalog ? (
            <Badge variant="secondary">Catalog Write Enabled</Badge>
          ) : null}
          {canAdjustStock ? <Badge variant="secondary">Stock Write Enabled</Badge> : null}
        </div>
      </div>

      {/* Deterministic KPI summary */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5">
              <Package className="size-3.5" aria-hidden="true" />
              Active SKUs
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {catalog.summary.activeSkuCount}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {catalog.summary.archivedSkuCount} archived (history preserved)
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              Available On Hand
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {catalog.summary.totalAvailableQty}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Sellable whole units in current branch scope
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5">
              <Truck className="size-3.5" aria-hidden="true" />
              Stock In Transit
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {catalog.summary.totalInTransitQty}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Tracked separately until transfer receipt
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-1.5">
              <TriangleAlert className="size-3.5" aria-hidden="true" />
              Low-Stock Alerts
            </CardDescription>
            <CardTitle className="text-2xl tabular-nums">
              {catalog.summary.lowStockSkuCount}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Active SKUs at or below reorder threshold
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="pt-6">
          <form
            className="grid gap-3 md:grid-cols-12 md:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              pushFilters({ page: 1 });
            }}
          >
            <div className="space-y-1.5 md:col-span-4">
              <Label htmlFor="inventory-search">Search SKU, Name, or Category</Label>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  id="inventory-search"
                  className="pl-8"
                  placeholder="e.g. SKU-ESP-001 or Coffee"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="inventory-category">Filter Category</Label>
              <select
                id="inventory-category"
                value={categoryInput}
                onChange={(e) => {
                  setCategoryInput(e.target.value);
                  pushFilters({ category: e.target.value, page: 1 });
                }}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                <option value="">All categories</option>
                {catalog.categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5 md:col-span-2">
              <Label htmlFor="inventory-status">Catalog Status</Label>
              <select
                id="inventory-status"
                value={statusInput}
                onChange={(e) => {
                  const val = e.target.value as "active" | "archived" | "all";
                  setStatusInput(val);
                  pushFilters({ status: val, page: 1 });
                }}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
              >
                <option value="active">Active SKUs</option>
                <option value="archived">Archived SKUs</option>
                <option value="all">All SKUs</option>
              </select>
            </div>

            <div className="flex items-center gap-2 pb-1.5 md:col-span-2">
              <input
                id="inventory-low-stock"
                type="checkbox"
                checked={lowStockInput}
                onChange={(e) => {
                  setLowStockInput(e.target.checked);
                  pushFilters({ lowStock: e.target.checked, page: 1 });
                }}
                className="size-4 accent-primary"
              />
              <Label htmlFor="inventory-low-stock" className="cursor-pointer font-normal">
                Low-stock only
              </Label>
            </div>

            <div className="flex gap-2 md:col-span-2">
              <Button type="submit" className="flex-1" variant="secondary">
                Filter
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setSearchInput("");
                  setCategoryInput("");
                  setStatusInput("active");
                  setLowStockInput(false);
                  router.push("/inventory");
                }}
              >
                Reset
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Catalog & Branch Stock Table */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Catalog &amp; Branch Stock</CardTitle>
            <CardDescription>
              Showing {catalog.items.length} of {catalog.totalCount} SKU(s) — Page{" "}
              {catalog.page} of {catalog.totalPages}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {catalog.items.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              No products match the active filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs tracking-wide text-muted-foreground uppercase">
                    <th className="py-2.5 pr-4 font-medium">SKU / Product</th>
                    <th className="py-2.5 pr-4 font-medium">Unit Price</th>
                    <th className="py-2.5 pr-4 font-medium">Threshold</th>
                    <th className="py-2.5 pr-4 font-medium">
                      Authorized Branch Balances
                    </th>
                    <th className="py-2.5 pr-4 font-medium">Scope Totals</th>
                    <th className="py-2.5 pr-4 font-medium">Status</th>
                    {canManageCatalog || canAdjustStock ? (
                      <th className="py-2.5 text-right font-medium">Actions</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {catalog.items.map((product) => (
                    <tr key={product.id} className="align-top">
                      <td className="py-3 pr-4">
                        <div className="font-mono text-xs font-medium text-foreground">
                          {product.sku}
                        </div>
                        <div className="font-medium text-foreground">{product.name}</div>
                        {product.category ? (
                          <div className="text-xs text-muted-foreground">
                            {product.category}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums whitespace-nowrap">
                        {formatMinorUnits(
                          product.unitPriceMinor,
                          currencyMinorUnits,
                          currencyCode,
                        )}
                      </td>
                      <td className="py-3 pr-4 tabular-nums">
                        {product.reorderThreshold} units
                      </td>
                      <td className="py-3 pr-4">
                        <div className="flex flex-wrap gap-1.5">
                          {product.branchBalances.map((bal) => (
                            <Badge
                              key={bal.branchId}
                              variant={bal.isLowStock ? "destructive" : "outline"}
                              className="font-mono text-xs tabular-nums"
                            >
                              {bal.branchCode}: {bal.availableQty}
                              {bal.inTransitQty > 0
                                ? ` (+${bal.inTransitQty} transit)`
                                : ""}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums whitespace-nowrap">
                        <div>{product.totalAvailableQty} avail</div>
                        {product.totalInTransitQty > 0 ? (
                          <div className="text-xs text-muted-foreground">
                            {product.totalInTransitQty} in transit
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 pr-4">
                        <div className="flex flex-col gap-1">
                          <Badge variant={product.isActive ? "secondary" : "outline"}>
                            {product.isActive ? `Active v${product.version}` : "Archived"}
                          </Badge>
                          {product.isLowStock && product.isActive ? (
                            <Badge variant="destructive">Low Stock</Badge>
                          ) : null}
                        </div>
                      </td>
                      {canManageCatalog || canAdjustStock ? (
                        <td className="py-3 text-right whitespace-nowrap">
                          <div className="inline-flex flex-wrap justify-end gap-1.5">
                            {canAdjustStock && product.isActive ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => prefillAdjustmentForProduct(product.id)}
                              >
                                <ArrowDownUp
                                  className="mr-1 size-3.5"
                                  aria-hidden="true"
                                />
                                Stock
                              </Button>
                            ) : null}
                            {canManageCatalog ? (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => startEditProduct(product)}
                                >
                                  <Pencil className="mr-1 size-3.5" aria-hidden="true" />
                                  Edit
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={isPending}
                                  onClick={() => handleQuickArchiveToggle(product)}
                                >
                                  {product.isActive ? (
                                    <>
                                      <Archive
                                        className="mr-1 size-3.5"
                                        aria-hidden="true"
                                      />
                                      Archive
                                    </>
                                  ) : (
                                    <>
                                      <RotateCcw
                                        className="mr-1 size-3.5"
                                        aria-hidden="true"
                                      />
                                      Restore
                                    </>
                                  )}
                                </Button>
                              </>
                            ) : null}
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          {catalog.totalPages > 1 ? (
            <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={catalog.page <= 1}
                onClick={() => pushFilters({ page: catalog.page - 1 })}
              >
                Previous
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                Page {catalog.page} of {catalog.totalPages}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={catalog.page >= catalog.totalPages}
                onClick={() => pushFilters({ page: catalog.page + 1 })}
              >
                Next
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Role-gated Operations: Catalog Upsert & Stock Adjustment */}
      {canManageCatalog || canAdjustStock ? (
        <div className="grid gap-6 lg:grid-cols-2">
          {canManageCatalog ? (
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Plus className="size-4" aria-hidden="true" />
                      {editingProductId
                        ? `Edit Product (v${editingVersion})`
                        : "Create Catalog SKU"}
                    </CardTitle>
                    <CardDescription>
                      SKUs are unique per organization. Archiving preserves ledger and
                      sales history.
                    </CardDescription>
                  </div>
                  {editingProductId ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={resetProductForm}
                    >
                      Cancel edit
                    </Button>
                  ) : null}
                </div>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleCatalogSubmit} className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="product-sku">SKU</Label>
                      <Input
                        id="product-sku"
                        required
                        placeholder="SKU-NEW-001"
                        value={sku}
                        onChange={(e) => setSku(e.target.value)}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="product-category">Product Category</Label>
                      <Input
                        id="product-category"
                        placeholder="e.g. Hardware"
                        value={category}
                        onChange={(e) => setCategory(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="product-name">Product Name</Label>
                    <Input
                      id="product-name"
                      required
                      placeholder="Industrial Barista Grinder"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="product-description">Description</Label>
                    <Input
                      id="product-description"
                      placeholder="Optional catalog notes"
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="product-price">Unit Price ({currencyCode})</Label>
                      <Input
                        id="product-price"
                        required
                        inputMode="decimal"
                        value={priceText}
                        onChange={(e) => setPriceText(e.target.value)}
                      />
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {parsedPricePreview !== null
                          ? `Stored as ${parsedPricePreview} minor units`
                          : "Invalid monetary amount"}
                      </p>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="product-threshold">
                        Low-Stock Reorder Threshold
                      </Label>
                      <Input
                        id="product-threshold"
                        required
                        type="number"
                        min={0}
                        step={1}
                        value={reorderThreshold}
                        onChange={(e) => setReorderThreshold(e.target.value)}
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <input
                      id="product-active"
                      type="checkbox"
                      checked={productActive}
                      onChange={(e) => setProductActive(e.target.checked)}
                      className="size-4 accent-primary"
                    />
                    <Label
                      htmlFor="product-active"
                      className="cursor-pointer font-normal"
                    >
                      Product active (uncheck to archive)
                    </Label>
                  </div>

                  {catalogFeedback ? (
                    <div
                      role="status"
                      className={
                        catalogFeedback.type === "ok"
                          ? "rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
                          : "rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                      }
                    >
                      {catalogFeedback.text}
                    </div>
                  ) : null}

                  <Button type="submit" disabled={isPending}>
                    {editingProductId ? "Save Product Changes" : "Create Product"}
                  </Button>
                </form>
              </CardContent>
            </Card>
          ) : null}

          {canAdjustStock ? (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ArrowDownUp className="size-4" aria-hidden="true" />
                  Receive &amp; Adjust Branch Stock
                </CardTitle>
                <CardDescription>
                  Every adjustment writes an immutable ledger entry and updates available
                  balance in one transaction.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {activeOnlyBranches.length === 0 || allActiveProducts.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    An active authorized branch and active product are required to record
                    stock movements.
                  </p>
                ) : (
                  <form onSubmit={handleAdjustSubmit} className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="adjust-branch">Target Branch</Label>
                        <select
                          id="adjust-branch"
                          value={selectedAdjBranchId}
                          onChange={(e) => setAdjBranchId(e.target.value)}
                          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          {activeOnlyBranches.map((branch) => (
                            <option key={branch.id} value={branch.id}>
                              {branch.code} · {branch.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="adjust-product">Active Product SKU</Label>
                        <select
                          id="adjust-product"
                          value={selectedAdjProductId}
                          onChange={(e) => setAdjProductId(e.target.value)}
                          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          {allActiveProducts.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.sku} · {p.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="adjust-reason">Adjustment Reason</Label>
                        <select
                          id="adjust-reason"
                          value={adjReason}
                          onChange={(e) => {
                            const nextReason = e.target.value as StockReasonCode;
                            setAdjReason(nextReason);
                            if (
                              nextReason === "DAMAGE_WRITE_OFF" &&
                              Number(adjDelta) > 0
                            ) {
                              setAdjDelta(String(-Math.abs(Number(adjDelta))));
                            } else if (
                              nextReason === "INITIAL_LOAD" &&
                              Number(adjDelta) < 0
                            ) {
                              setAdjDelta(String(Math.abs(Number(adjDelta))));
                            }
                          }}
                          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                        >
                          {STOCK_REASON_CODES.map((code) => (
                            <option key={code} value={code}>
                              {REASON_LABELS[code]}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="adjust-delta">Whole-Unit Quantity Delta</Label>
                        <Input
                          id="adjust-delta"
                          required
                          type="number"
                          step={1}
                          value={adjDelta}
                          onChange={(e) => setAdjDelta(e.target.value)}
                        />
                      </div>
                    </div>

                    {adjReason === "REVERSAL" ? (
                      <div className="space-y-1.5">
                        <Label htmlFor="adjust-source-id">Target Ledger Entry ID</Label>
                        <Input
                          id="adjust-source-id"
                          required
                          placeholder="UUID of stock_ledger entry to reverse"
                          value={adjSourceId}
                          onChange={(e) => setAdjSourceId(e.target.value)}
                        />
                      </div>
                    ) : null}

                    <div className="space-y-1.5">
                      <Label htmlFor="adjust-notes">Reason Notes (Required)</Label>
                      <Input
                        id="adjust-notes"
                        required
                        placeholder="Receiving slip, count verification, or damage cause"
                        value={adjNotes}
                        onChange={(e) => setAdjNotes(e.target.value)}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-mono">
                        Idempotency: {adjIdemKey.slice(0, 18)}...
                      </span>
                      <button
                        type="button"
                        className="underline hover:text-foreground"
                        onClick={() => setAdjIdemKey(generateClientKey())}
                      >
                        Rotate key
                      </button>
                    </div>

                    {stockFeedback ? (
                      <div
                        role="status"
                        className={
                          stockFeedback.type === "ok"
                            ? "rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
                            : "rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                        }
                      >
                        {stockFeedback.text}
                      </div>
                    ) : null}

                    <Button type="submit" disabled={isPending}>
                      Record Stock Movement
                    </Button>
                  </form>
                )}
              </CardContent>
            </Card>
          ) : null}
        </div>
      ) : null}

      {/* Append-Only Stock Movement History */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent Stock Movement Ledger</CardTitle>
          <CardDescription>
            Append-only movement history scoped to your authorized branches (
            {movements.totalCount} total entries).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {movements.items.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              No stock ledger movements recorded in this branch scope yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs tracking-wide text-muted-foreground uppercase">
                    <th className="py-2 pr-4 font-medium">When</th>
                    <th className="py-2 pr-4 font-medium">Branch</th>
                    <th className="py-2 pr-4 font-medium">SKU</th>
                    <th className="py-2 pr-4 font-medium">Reason / Source</th>
                    <th className="py-2 pr-4 font-medium">Avail Delta</th>
                    <th className="py-2 pr-4 font-medium">Transit Delta</th>
                    <th className="py-2 pr-4 font-medium">Notes &amp; Actor</th>
                    {canAdjustStock ? (
                      <th className="py-2 text-right font-medium">Correct</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {movements.items.map((entry) => (
                    <tr key={entry.id} className="align-top">
                      <td className="py-2.5 pr-4 font-mono text-xs whitespace-nowrap text-muted-foreground">
                        {entry.createdAt.slice(0, 19).replace("T", " ")} UTC
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs">
                        {entry.branchCode}
                      </td>
                      <td className="py-2.5 pr-4">
                        <div className="font-mono text-xs font-medium">{entry.sku}</div>
                        <div className="text-xs text-muted-foreground">
                          {entry.productName}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4">
                        <Badge variant="outline" className="font-mono text-xs">
                          {entry.reasonCode}
                        </Badge>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {entry.sourceType}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 font-mono font-medium tabular-nums">
                        <span
                          className={
                            entry.availableDelta > 0
                              ? "text-emerald-600 dark:text-emerald-400"
                              : entry.availableDelta < 0
                                ? "text-amber-700 dark:text-amber-400"
                                : "text-muted-foreground"
                          }
                        >
                          {entry.availableDelta > 0
                            ? `+${entry.availableDelta}`
                            : entry.availableDelta}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 font-mono tabular-nums text-muted-foreground">
                        {entry.inTransitDelta > 0
                          ? `+${entry.inTransitDelta}`
                          : entry.inTransitDelta}
                      </td>
                      <td className="py-2.5 pr-4 text-xs">
                        <div>{entry.notes ?? "—"}</div>
                        <div className="text-muted-foreground">{entry.actorLabel}</div>
                      </td>
                      {canAdjustStock ? (
                        <td className="py-2.5 text-right whitespace-nowrap">
                          {entry.availableDelta !== 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => prefillReversal(entry)}
                            >
                              Reverse
                            </Button>
                          ) : null}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
