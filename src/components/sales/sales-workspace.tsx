"use client";

import * as React from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  CheckCircle2,
  History,
  Plus,
  ReceiptText,
  RotateCcw,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  recordReturnAction,
  recordSaleAction,
  type RecordReturnResult,
  type RecordSaleResult,
} from "@/app/actions/sales";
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
import { formatMinorUnits } from "@/lib/money";
import {
  calculateSalePreviewMinor,
  type SalesHistoryResult,
  type SalesProductOption,
  type SaleView,
} from "@/lib/services/sales";
import type { BranchSummary } from "@/types/database";

export interface SalesWorkspaceProps {
  currencyCode: string;
  currencyMinorUnits: number;
  activeBranchId: string;
  authorizedBranches: BranchSummary[];
  productOptions: SalesProductOption[];
  history: SalesHistoryResult;
  canMutateSales: boolean;
  canMutateReturns: boolean;
  initialSaleIdempotencyKey?: string;
  initialReturnIdempotencyKey?: string;
}

interface CheckoutLineDraft {
  key: string;
  productId: string;
  quantity: string;
}

type ReturnCondition = "RESTOCKABLE" | "NON_RESTOCKABLE";

interface ReturnLineDraft {
  quantity: string;
  condition: ReturnCondition;
}

function generateClientKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ep-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function formatUtcTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const min = String(date.getUTCMinutes()).padStart(2, "0");
  const ss = String(date.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss} UTC`;
}

function parseWholeInteger(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return null;
  }
  return parsed;
}

export function SalesWorkspace({
  currencyCode,
  currencyMinorUnits,
  activeBranchId,
  authorizedBranches,
  productOptions,
  history,
  canMutateSales,
  canMutateReturns,
  initialSaleIdempotencyKey,
  initialReturnIdempotencyKey,
}: SalesWorkspaceProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = React.useTransition();

  const activeOnlyBranches = React.useMemo(
    () => authorizedBranches.filter((b) => b.isActive),
    [authorizedBranches],
  );
  const branchMap = React.useMemo(
    () => new Map(authorizedBranches.map((b) => [b.id, b])),
    [authorizedBranches],
  );
  const productMap = React.useMemo(
    () => new Map(productOptions.map((p) => [p.id, p])),
    [productOptions],
  );
  const saleItemMap = React.useMemo(() => {
    const map = new Map<string, { sku: string; productName: string }>();
    for (const sale of history.sales) {
      for (const item of sale.items) {
        map.set(item.id, { sku: item.sku, productName: item.productName });
      }
    }
    return map;
  }, [history.sales]);

  const defaultBranchId =
    activeBranchId !== "all" && activeOnlyBranches.some((b) => b.id === activeBranchId)
      ? activeBranchId
      : (activeOnlyBranches[0]?.id ?? "");

  // POS checkout form state
  const [saleBranchId, setSaleBranchId] = React.useState(defaultBranchId);
  const [lines, setLines] = React.useState<CheckoutLineDraft[]>(() => [
    {
      key: "line-1",
      productId: productOptions[0]?.id ?? "",
      quantity: "1",
    },
  ]);
  const [lineSeq, setLineSeq] = React.useState(2);
  const [saleNotes, setSaleNotes] = React.useState("");
  const [saleIdemKey, setSaleIdemKey] = React.useState(
    () => initialSaleIdempotencyKey ?? "",
  );
  const [saleError, setSaleError] = React.useState<string | null>(null);
  const [lastReceipt, setLastReceipt] = React.useState<RecordSaleResult | null>(null);

  // Return workflow state
  const [selectedReturnSaleId, setSelectedReturnSaleId] = React.useState<string | null>(
    null,
  );
  const [returnDrafts, setReturnDrafts] = React.useState<Record<string, ReturnLineDraft>>(
    {},
  );
  const [returnReason, setReturnReason] = React.useState("");
  const [returnIdemKey, setReturnIdemKey] = React.useState(
    () => initialReturnIdempotencyKey ?? "",
  );
  const [returnError, setReturnError] = React.useState<string | null>(null);
  const [lastReturnResult, setLastReturnResult] =
    React.useState<RecordReturnResult | null>(null);

  const selectedSaleBranchId = activeOnlyBranches.some((b) => b.id === saleBranchId)
    ? saleBranchId
    : defaultBranchId;

  const resolvedLines = React.useMemo(
    () =>
      lines.map((line) => {
        const effectiveProductId = productMap.has(line.productId)
          ? line.productId
          : (productOptions[0]?.id ?? "");
        const product = productMap.get(effectiveProductId) ?? null;
        const parsedQty = parseWholeInteger(line.quantity, 1, 1_000_000_000);
        const availableInBranch = product
          ? (product.branchAvailableByBranchId[selectedSaleBranchId] ?? 0)
          : 0;
        return {
          ...line,
          effectiveProductId,
          product,
          parsedQty,
          availableInBranch,
        };
      }),
    [lines, productMap, productOptions, selectedSaleBranchId],
  );

  const checkoutPreviewMinor = React.useMemo(() => {
    if (resolvedLines.length === 0) return null;
    const previewInputs: Array<{ unitPriceMinor: number; quantity: number }> = [];
    for (const line of resolvedLines) {
      if (!line.product || line.parsedQty === null) {
        return null;
      }
      previewInputs.push({
        unitPriceMinor: line.product.unitPriceMinor,
        quantity: line.parsedQty,
      });
    }
    return calculateSalePreviewMinor(previewInputs);
  }, [resolvedLines]);

  const selectedReturnSale: SaleView | null = React.useMemo(() => {
    if (!selectedReturnSaleId) return null;
    return history.sales.find((s) => s.id === selectedReturnSaleId) ?? null;
  }, [history.sales, selectedReturnSaleId]);

  const eligibleReturnItems = React.useMemo(
    () =>
      selectedReturnSale
        ? selectedReturnSale.items.filter((item) => item.remainingEligibleQty > 0)
        : [],
    [selectedReturnSale],
  );

  const returnPreviewMinor = React.useMemo(() => {
    if (!selectedReturnSale || eligibleReturnItems.length === 0) return 0;
    const previewItems: Array<{ unitPriceMinor: number; quantity: number }> = [];
    for (const item of eligibleReturnItems) {
      const draft = returnDrafts[item.id];
      const qty = parseWholeInteger(draft?.quantity ?? "0", 0, item.remainingEligibleQty);
      if (qty === null) return null;
      if (qty > 0) {
        previewItems.push({
          unitPriceMinor: item.unitPriceMinor,
          quantity: qty,
        });
      }
    }
    return calculateSalePreviewMinor(previewItems);
  }, [selectedReturnSale, eligibleReturnItems, returnDrafts]);

  function handleAddLine() {
    const usedIds = new Set(resolvedLines.map((l) => l.effectiveProductId));
    const nextOption =
      productOptions.find((p) => !usedIds.has(p.id)) ?? productOptions[0];
    setLines((prev) => [
      ...prev,
      {
        key: `line-${lineSeq}`,
        productId: nextOption?.id ?? "",
        quantity: "1",
      },
    ]);
    setLineSeq((n) => n + 1);
    setSaleError(null);
  }

  function handleRemoveLine(lineKey: string) {
    setLines((prev) => {
      if (prev.length <= 1) return prev;
      return prev.filter((line) => line.key !== lineKey);
    });
    setSaleError(null);
  }

  function handleUpdateLine(
    lineKey: string,
    patch: Partial<Pick<CheckoutLineDraft, "productId" | "quantity">>,
  ) {
    setLines((prev) =>
      prev.map((line) => (line.key === lineKey ? { ...line, ...patch } : line)),
    );
    setSaleError(null);
  }

  function handleSaleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaleError(null);

    if (!selectedSaleBranchId) {
      setSaleError("Select an active authorized branch before completing a sale.");
      return;
    }

    const itemsPayload: Array<{ productId: string; quantity: number }> = [];
    for (let i = 0; i < resolvedLines.length; i += 1) {
      const line = resolvedLines[i];
      if (!line || !line.product) {
        setSaleError(`Select an active product SKU on line ${i + 1}.`);
        return;
      }
      if (line.parsedQty === null) {
        setSaleError(`Enter a positive whole-unit integer quantity on line ${i + 1}.`);
        return;
      }
      itemsPayload.push({
        productId: line.effectiveProductId,
        quantity: line.parsedQty,
      });
    }

    if (itemsPayload.length === 0) {
      setSaleError("Add at least one item to complete a sale.");
      return;
    }

    const effectiveKey = saleIdemKey.trim() || generateClientKey();
    if (!saleIdemKey.trim()) {
      setSaleIdemKey(effectiveKey);
    }

    startTransition(async () => {
      const res = await recordSaleAction({
        branchId: selectedSaleBranchId,
        items: itemsPayload,
        idempotencyKey: effectiveKey,
        notes: saleNotes.trim() || null,
      });

      if (!res.ok) {
        setSaleError(res.error.message);
        return;
      }

      setLastReceipt(res.data);
      setSaleNotes("");
      setLines([
        {
          key: `line-${lineSeq}`,
          productId: productOptions[0]?.id ?? "",
          quantity: "1",
        },
      ]);
      setLineSeq((n) => n + 1);
      setSaleIdemKey(generateClientKey());
      router.refresh();
    });
  }

  function openReturnPanel(sale: SaleView) {
    const drafts: Record<string, ReturnLineDraft> = {};
    for (const item of sale.items) {
      if (item.remainingEligibleQty > 0) {
        drafts[item.id] = {
          quantity: "0",
          condition: "RESTOCKABLE",
        };
      }
    }
    setSelectedReturnSaleId(sale.id);
    setReturnDrafts(drafts);
    setReturnReason("");
    setReturnError(null);
    setReturnIdemKey(generateClientKey());
  }

  function handleUpdateReturnDraft(saleItemId: string, patch: Partial<ReturnLineDraft>) {
    setReturnDrafts((prev) => {
      const existing = prev[saleItemId] ?? {
        quantity: "0",
        condition: "RESTOCKABLE" as const,
      };
      return {
        ...prev,
        [saleItemId]: { ...existing, ...patch },
      };
    });
    setReturnError(null);
  }

  function handleReturnSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setReturnError(null);

    if (!selectedReturnSale) {
      setReturnError("Select a completed sale to process a return.");
      return;
    }

    const cleanedReason = returnReason.trim();
    if (!cleanedReason) {
      setReturnError("Return reason is required.");
      return;
    }

    const itemsPayload: Array<{
      saleItemId: string;
      quantity: number;
      condition: ReturnCondition;
    }> = [];

    for (const item of eligibleReturnItems) {
      const draft = returnDrafts[item.id] ?? {
        quantity: "0",
        condition: "RESTOCKABLE" as const,
      };
      const qty = parseWholeInteger(draft.quantity, 0, 1_000_000_000);
      if (qty === null) {
        setReturnError(
          `Return quantity for ${item.sku} must be a non-negative whole integer.`,
        );
        return;
      }
      if (qty > item.remainingEligibleQty) {
        setReturnError(
          `Return quantity for ${item.sku} cannot exceed ${item.remainingEligibleQty} eligible unit(s).`,
        );
        return;
      }
      if (qty > 0) {
        itemsPayload.push({
          saleItemId: item.id,
          quantity: qty,
          condition: draft.condition,
        });
      }
    }

    if (itemsPayload.length === 0) {
      setReturnError(
        "Set a return quantity of at least 1 on one or more eligible items.",
      );
      return;
    }

    const effectiveKey = returnIdemKey.trim() || generateClientKey();
    if (!returnIdemKey.trim()) {
      setReturnIdemKey(effectiveKey);
    }

    startTransition(async () => {
      const res = await recordReturnAction({
        branchId: selectedReturnSale.branchId,
        originalSaleId: selectedReturnSale.id,
        items: itemsPayload,
        reason: cleanedReason,
        idempotencyKey: effectiveKey,
      });

      if (!res.ok) {
        setReturnError(res.error.message);
        return;
      }

      setLastReturnResult(res.data);
      setSelectedReturnSaleId(null);
      setReturnDrafts({});
      setReturnReason("");
      setReturnIdemKey(generateClientKey());
      router.refresh();
    });
  }

  function goToSalesPage(nextPage: number) {
    const next = new URLSearchParams(searchParams.toString());
    if (nextPage > 1) {
      next.set("page", String(nextPage));
    } else {
      next.delete("page");
    }
    const qs = next.toString();
    router.push(qs ? `/sales?${qs}` : "/sales");
  }

  return (
    <div className="space-y-6">
      {/* Header & Role Badges */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Sales &amp; Returns
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Atomic branch checkout with server-calculated unit price snapshots and
            eligible-quantity guarded returns.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">
            {activeBranchId === "all"
              ? `Viewing ${activeOnlyBranches.length} authorized branches`
              : (() => {
                  const active = authorizedBranches.find((b) => b.id === activeBranchId);
                  return active
                    ? `Scoped to ${active.code} · ${active.name}`
                    : "Scoped branch";
                })()}
          </Badge>
          {canMutateSales ? <Badge variant="secondary">Sales Write Enabled</Badge> : null}
          {canMutateReturns ? (
            <Badge variant="secondary">Returns Write Enabled</Badge>
          ) : null}
        </div>
      </div>

      {/* MVP Scope Disclaimer */}
      <section
        aria-label="MVP scope disclaimer"
        className="rounded-lg border border-amber-300 bg-amber-50/80 px-4 py-3 text-xs text-amber-950"
      >
        <div className="flex items-start gap-2.5">
          <TriangleAlert
            className="mt-0.5 size-4 shrink-0 text-amber-800"
            aria-hidden="true"
          />
          <p className="leading-relaxed font-medium">
            Internal POS &amp; Returns — server-calculated minor-unit pricing; no external
            payment processing or tax compliance claims
          </p>
        </div>
      </section>

      {/* Server Receipt Confirmation */}
      {lastReceipt ? (
        <Card role="status" className="border-emerald-500/40 bg-emerald-500/5">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-emerald-800">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                <CardTitle className="text-base">
                  Sale Completed — Receipt Confirmed
                </CardTitle>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setLastReceipt(null)}
              >
                Dismiss
              </Button>
            </div>
            <CardDescription className="font-mono text-xs text-emerald-900">
              Sale ID: {lastReceipt.saleId} ·{" "}
              {formatUtcTimestamp(lastReceipt.completedAt)}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/20 bg-background/80 px-3 py-2">
              <div>
                <span className="text-xs text-muted-foreground">Branch: </span>
                <span className="font-medium">
                  {(() => {
                    const br = branchMap.get(lastReceipt.branchId);
                    return br ? `${br.code} · ${br.name}` : lastReceipt.branchId;
                  })()}
                </span>
              </div>
              <div className="font-mono font-semibold tabular-nums">
                Total:{" "}
                {formatMinorUnits(
                  lastReceipt.totalMinor,
                  lastReceipt.currencyMinorUnits,
                  lastReceipt.currencyCode,
                )}
              </div>
            </div>
            <ul className="divide-y divide-border/70 rounded-md border border-border bg-background/80 text-xs">
              {lastReceipt.items.map((item) => {
                const prod = productMap.get(item.productId);
                return (
                  <li
                    key={item.saleItemId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <div>
                      <span className="font-mono font-medium">
                        {prod?.sku ?? item.productId.slice(0, 8)}
                      </span>{" "}
                      <span>{prod?.name ?? "Item"}</span>
                    </div>
                    <div className="font-mono text-muted-foreground tabular-nums">
                      {item.quantity} ×{" "}
                      {formatMinorUnits(
                        item.unitPriceMinor,
                        lastReceipt.currencyMinorUnits,
                        lastReceipt.currencyCode,
                      )}{" "}
                      ={" "}
                      <span className="font-medium text-foreground">
                        {formatMinorUnits(
                          item.lineTotalMinor,
                          lastReceipt.currencyMinorUnits,
                          lastReceipt.currencyCode,
                        )}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {/* Refund Confirmation */}
      {lastReturnResult ? (
        <Card role="status" className="border-emerald-500/40 bg-emerald-500/5">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-emerald-800">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                <CardTitle className="text-base">
                  Return Completed — Refund Confirmed
                </CardTitle>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setLastReturnResult(null)}
              >
                Dismiss
              </Button>
            </div>
            <CardDescription className="font-mono text-xs text-emerald-900">
              Return ID: {lastReturnResult.returnId} · Original Sale:{" "}
              {lastReturnResult.originalSaleId} ·{" "}
              {formatUtcTimestamp(lastReturnResult.completedAt)}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/20 bg-background/80 px-3 py-2">
              <div>
                <span className="text-xs text-muted-foreground">Branch: </span>
                <span className="font-medium">
                  {(() => {
                    const br = branchMap.get(lastReturnResult.branchId);
                    return br ? `${br.code} · ${br.name}` : lastReturnResult.branchId;
                  })()}
                </span>
              </div>
              <div className="font-mono font-semibold tabular-nums">
                Refund Total:{" "}
                {formatMinorUnits(
                  lastReturnResult.totalRefundMinor,
                  currencyMinorUnits,
                  currencyCode,
                )}
              </div>
            </div>
            <ul className="divide-y divide-border/70 rounded-md border border-border bg-background/80 text-xs">
              {lastReturnResult.items.map((item) => {
                const saleItem = saleItemMap.get(item.saleItemId);
                const prod = productMap.get(item.productId);
                const sku = saleItem?.sku ?? prod?.sku ?? item.productId.slice(0, 8);
                const itemName = saleItem?.productName ?? prod?.name ?? "Item";
                return (
                  <li
                    key={item.returnItemId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-medium">{sku}</span>
                      <span>{itemName}</span>
                      <Badge
                        variant={
                          item.condition === "RESTOCKABLE" ? "secondary" : "destructive"
                        }
                        className="font-mono text-[11px]"
                      >
                        {item.condition}
                      </Badge>
                    </div>
                    <div className="font-mono text-muted-foreground tabular-nums">
                      {item.quantity} unit(s) · Refund{" "}
                      <span className="font-medium text-foreground">
                        {formatMinorUnits(
                          item.refundAmountMinor,
                          currencyMinorUnits,
                          currencyCode,
                        )}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {/* POS Checkout Form (sales:mutate only) */}
      {canMutateSales ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ReceiptText className="size-4" aria-hidden="true" />
              POS Checkout
            </CardTitle>
            <CardDescription>
              Authoritative unit prices and branch available stock are verified inside a
              single database transaction.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {activeOnlyBranches.length === 0 || productOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                An active authorized branch and at least one active catalog product are
                required to record sales.
              </p>
            ) : (
              <form onSubmit={handleSaleSubmit} className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="sale-branch">Target Branch</Label>
                    <select
                      id="sale-branch"
                      value={selectedSaleBranchId}
                      onChange={(e) => {
                        setSaleBranchId(e.target.value);
                        setSaleError(null);
                      }}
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
                    <Label htmlFor="sale-notes">Sale Notes (Optional)</Label>
                    <Input
                      id="sale-notes"
                      maxLength={1000}
                      placeholder="Optional receipt reference or counter note"
                      value={saleNotes}
                      onChange={(e) => setSaleNotes(e.target.value)}
                    />
                  </div>
                </div>

                {/* Line Items */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">
                      Checkout Line Items
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleAddLine}
                    >
                      <Plus className="mr-1 size-3.5" aria-hidden="true" />
                      Add Line
                    </Button>
                  </div>

                  <div className="space-y-3">
                    {resolvedLines.map((line, idx) => {
                      const lineTotalPreview =
                        line.product && line.parsedQty !== null
                          ? calculateSalePreviewMinor([
                              {
                                unitPriceMinor: line.product.unitPriceMinor,
                                quantity: line.parsedQty,
                              },
                            ])
                          : null;
                      const exceedsStock =
                        line.parsedQty !== null &&
                        line.parsedQty > line.availableInBranch;

                      return (
                        <div
                          key={line.key}
                          className="rounded-lg border border-border bg-muted/20 p-3"
                        >
                          <div className="grid gap-3 md:grid-cols-12 md:items-end">
                            <div className="space-y-1.5 md:col-span-6">
                              <Label htmlFor={`sale-line-product-${line.key}`}>
                                {idx === 0
                                  ? "Product SKU"
                                  : `Product SKU (Line ${idx + 1})`}
                              </Label>
                              <select
                                id={`sale-line-product-${line.key}`}
                                value={line.effectiveProductId}
                                onChange={(e) =>
                                  handleUpdateLine(line.key, {
                                    productId: e.target.value,
                                  })
                                }
                                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                              >
                                {productOptions.map((product) => {
                                  const available =
                                    product.branchAvailableByBranchId[
                                      selectedSaleBranchId
                                    ] ?? 0;
                                  const priceLabel = formatMinorUnits(
                                    product.unitPriceMinor,
                                    currencyMinorUnits,
                                    currencyCode,
                                  );
                                  return (
                                    <option key={product.id} value={product.id}>
                                      {product.sku} · {product.name} — {priceLabel} (
                                      {available} avail)
                                    </option>
                                  );
                                })}
                              </select>
                            </div>

                            <div className="space-y-1.5 md:col-span-3">
                              <Label htmlFor={`sale-line-qty-${line.key}`}>
                                {idx === 0
                                  ? "Whole-Unit Quantity"
                                  : `Whole-Unit Quantity (Line ${idx + 1})`}
                              </Label>
                              <Input
                                id={`sale-line-qty-${line.key}`}
                                required
                                type="number"
                                min={1}
                                step={1}
                                className="tabular-nums"
                                value={line.quantity}
                                onChange={(e) =>
                                  handleUpdateLine(line.key, {
                                    quantity: e.target.value,
                                  })
                                }
                              />
                            </div>

                            <div className="flex items-center justify-between gap-2 md:col-span-3 md:justify-end">
                              <span className="font-mono text-xs font-medium text-foreground tabular-nums">
                                {lineTotalPreview !== null
                                  ? formatMinorUnits(
                                      lineTotalPreview,
                                      currencyMinorUnits,
                                      currencyCode,
                                    )
                                  : "—"}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={lines.length <= 1}
                                onClick={() => handleRemoveLine(line.key)}
                              >
                                <Trash2 className="mr-1 size-3.5" aria-hidden="true" />
                                Remove Line
                              </Button>
                            </div>
                          </div>

                          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span
                              className={
                                exceedsStock ? "text-amber-700" : "text-muted-foreground"
                              }
                            >
                              Available in selected branch: {line.availableInBranch}{" "}
                              unit(s)
                              {exceedsStock
                                ? " — exceeds cached available stock (server enforces)"
                                : ""}
                            </span>
                            {line.product ? (
                              <span className="font-mono text-muted-foreground tabular-nums">
                                Unit price:{" "}
                                {formatMinorUnits(
                                  line.product.unitPriceMinor,
                                  currencyMinorUnits,
                                  currencyCode,
                                )}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Subtotal Preview & Idempotency */}
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-4 py-3">
                  <div>
                    <div className="text-sm font-medium text-foreground">
                      Estimated Subtotal
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Calculated in minor units from current catalog prices
                    </div>
                  </div>
                  <div className="font-mono text-lg font-semibold text-foreground tabular-nums">
                    {checkoutPreviewMinor !== null
                      ? formatMinorUnits(
                          checkoutPreviewMinor,
                          currencyMinorUnits,
                          currencyCode,
                        )
                      : "Invalid line quantity"}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="font-mono">
                    Idempotency:{" "}
                    {saleIdemKey
                      ? `${saleIdemKey.slice(0, 18)}...`
                      : "Auto-generated on submit"}
                  </span>
                  <button
                    type="button"
                    className="underline hover:text-foreground"
                    onClick={() => setSaleIdemKey(generateClientKey())}
                  >
                    Rotate key
                  </button>
                </div>

                {saleError ? (
                  <div
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {saleError}
                  </div>
                ) : null}

                <Button type="submit" disabled={isPending}>
                  Complete Sale
                </Button>
              </form>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Interactive Return Panel (returns:mutate & selected sale) */}
      {canMutateReturns && selectedReturnSale && eligibleReturnItems.length > 0 ? (
        <Card className="border-primary/40">
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2 text-base">
                  <RotateCcw className="size-4" aria-hidden="true" />
                  Process Return
                </CardTitle>
                <CardDescription>
                  Original Sale{" "}
                  <span className="font-mono text-foreground">
                    {selectedReturnSale.id}
                  </span>{" "}
                  · {selectedReturnSale.branchCode} · {selectedReturnSale.branchName}
                </CardDescription>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setSelectedReturnSaleId(null);
                  setReturnError(null);
                }}
              >
                Cancel
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleReturnSubmit} className="space-y-4">
              <div className="space-y-3">
                {eligibleReturnItems.map((item) => {
                  const draft = returnDrafts[item.id] ?? {
                    quantity: "0",
                    condition: "RESTOCKABLE" as const,
                  };
                  return (
                    <div
                      key={item.id}
                      className="rounded-lg border border-border bg-muted/20 p-3"
                    >
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          <span className="font-mono font-medium text-foreground">
                            {item.sku}
                          </span>{" "}
                          <span className="font-medium text-foreground">
                            · {item.productName}
                          </span>
                        </div>
                        <div className="font-mono text-muted-foreground tabular-nums">
                          Sold: {item.quantity} · Returned: {item.returnedQty} · Eligible:{" "}
                          <span className="font-semibold text-foreground">
                            {item.remainingEligibleQty}
                          </span>{" "}
                          · Unit:{" "}
                          {formatMinorUnits(
                            item.unitPriceMinor,
                            selectedReturnSale.currencyMinorUnits,
                            selectedReturnSale.currencyCode,
                          )}
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <Label htmlFor={`return-qty-${item.id}`}>
                            Return Quantity ({item.sku})
                          </Label>
                          <Input
                            id={`return-qty-${item.id}`}
                            type="number"
                            min={0}
                            max={item.remainingEligibleQty}
                            step={1}
                            className="tabular-nums"
                            value={draft.quantity}
                            onChange={(e) =>
                              handleUpdateReturnDraft(item.id, {
                                quantity: e.target.value,
                              })
                            }
                          />
                        </div>

                        <div className="space-y-1.5">
                          <Label htmlFor={`return-condition-${item.id}`}>
                            Condition ({item.sku})
                          </Label>
                          <select
                            id={`return-condition-${item.id}`}
                            value={draft.condition}
                            onChange={(e) =>
                              handleUpdateReturnDraft(item.id, {
                                condition: e.target.value as ReturnCondition,
                              })
                            }
                            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                          >
                            <option value="RESTOCKABLE">
                              RESTOCKABLE (Restock to branch)
                            </option>
                            <option value="NON_RESTOCKABLE">
                              NON_RESTOCKABLE (Damaged / do not restock)
                            </option>
                          </select>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="return-reason">Return Reason</Label>
                <Input
                  id="return-reason"
                  required
                  maxLength={1000}
                  placeholder="Customer returned unopened unit or defective item"
                  value={returnReason}
                  onChange={(e) => setReturnReason(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-4 py-2.5 text-sm">
                <span className="font-medium text-foreground">Estimated Refund</span>
                <span className="font-mono text-base font-semibold text-foreground tabular-nums">
                  {returnPreviewMinor !== null
                    ? formatMinorUnits(
                        returnPreviewMinor,
                        selectedReturnSale.currencyMinorUnits,
                        selectedReturnSale.currencyCode,
                      )
                    : "Invalid return quantity"}
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="font-mono">
                  Idempotency:{" "}
                  {returnIdemKey
                    ? `${returnIdemKey.slice(0, 18)}...`
                    : "Auto-generated on submit"}
                </span>
                <button
                  type="button"
                  className="underline hover:text-foreground"
                  onClick={() => setReturnIdemKey(generateClientKey())}
                >
                  Rotate key
                </button>
              </div>

              {returnError ? (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  {returnError}
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={isPending}>
                  Submit Return
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setSelectedReturnSaleId(null);
                    setReturnError(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      {/* Recent Sales Table */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Recent Sales</CardTitle>
          <CardDescription>
            Showing {history.sales.length} of {history.totalSalesCount} sale(s) — Page{" "}
            {history.page} of {history.totalPages}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {history.sales.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
              No completed sales recorded in this branch scope yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[840px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs tracking-wide text-muted-foreground uppercase">
                    <th className="py-2.5 pr-4 font-medium">Sale ID</th>
                    <th className="py-2.5 pr-4 font-medium">Branch</th>
                    <th className="py-2.5 pr-4 font-medium">Completed At</th>
                    <th className="py-2.5 pr-4 font-medium">Cashier</th>
                    <th className="py-2.5 pr-4 font-medium">Items</th>
                    <th className="py-2.5 pr-4 font-medium">Total</th>
                    {canMutateReturns ? (
                      <th className="py-2.5 text-right font-medium">Actions</th>
                    ) : null}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {history.sales.map((sale) => {
                    const hasEligible = sale.items.some(
                      (item) => item.remainingEligibleQty > 0,
                    );
                    return (
                      <tr key={sale.id} className="align-top">
                        <td className="py-3 pr-4 font-mono text-xs break-all text-foreground">
                          {sale.id}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="font-mono text-xs font-medium">
                            {sale.branchCode}
                          </div>
                          <div className="text-xs text-muted-foreground">
                            {sale.branchName}
                          </div>
                        </td>
                        <td className="py-3 pr-4 font-mono text-xs whitespace-nowrap text-muted-foreground">
                          {formatUtcTimestamp(sale.completedAt)}
                        </td>
                        <td className="py-3 pr-4 text-xs text-foreground">
                          {sale.actorLabel}
                        </td>
                        <td className="py-3 pr-4">
                          <div className="space-y-2">
                            {sale.items.map((item) => (
                              <div key={item.id} className="space-y-0.5 text-xs">
                                <div className="font-medium text-foreground">
                                  <span className="font-mono">{item.sku}</span> ·{" "}
                                  {item.productName}
                                </div>
                                <div className="font-mono text-muted-foreground tabular-nums">
                                  {item.quantity} ×{" "}
                                  {formatMinorUnits(
                                    item.unitPriceMinor,
                                    sale.currencyMinorUnits,
                                    sale.currencyCode,
                                  )}{" "}
                                  ={" "}
                                  {formatMinorUnits(
                                    item.lineTotalMinor,
                                    sale.currencyMinorUnits,
                                    sale.currencyCode,
                                  )}
                                </div>
                                <div className="text-muted-foreground tabular-nums">
                                  Returned: {item.returnedQty} · Eligible:{" "}
                                  {item.remainingEligibleQty}
                                </div>
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 pr-4 font-mono font-medium whitespace-nowrap tabular-nums">
                          {formatMinorUnits(
                            sale.totalMinor,
                            sale.currencyMinorUnits,
                            sale.currencyCode,
                          )}
                        </td>
                        {canMutateReturns ? (
                          <td className="py-3 text-right whitespace-nowrap">
                            {hasEligible ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={
                                  selectedReturnSaleId === sale.id
                                    ? "secondary"
                                    : "outline"
                                }
                                onClick={() => openReturnPanel(sale)}
                              >
                                Process Return
                              </Button>
                            ) : (
                              <Badge variant="outline">Fully Returned</Badge>
                            )}
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {history.totalPages > 1 ? (
            <div className="mt-4 flex items-center justify-between border-t border-border pt-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={history.page <= 1}
                onClick={() => goToSalesPage(history.page - 1)}
              >
                Previous
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                Page {history.page} of {history.totalPages}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={history.page >= history.totalPages}
                onClick={() => goToSalesPage(history.page + 1)}
              >
                Next
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Completed Returns History Table */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="size-4" aria-hidden="true" />
            Completed Returns History
          </CardTitle>
          <CardDescription>
            Recent processed returns scoped to your authorized branches (up to 25 most
            recent records).
          </CardDescription>
        </CardHeader>
        <CardContent>
          {history.returns.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              No completed returns recorded in this branch scope yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[840px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs tracking-wide text-muted-foreground uppercase">
                    <th className="py-2 pr-4 font-medium">When</th>
                    <th className="py-2 pr-4 font-medium">Branch</th>
                    <th className="py-2 pr-4 font-medium">Original Sale</th>
                    <th className="py-2 pr-4 font-medium">Reason</th>
                    <th className="py-2 pr-4 font-medium">Items</th>
                    <th className="py-2 text-right font-medium">Refund Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {history.returns.map((ret) => (
                    <tr key={ret.id} className="align-top">
                      <td className="py-2.5 pr-4 font-mono text-xs whitespace-nowrap text-muted-foreground">
                        {formatUtcTimestamp(ret.completedAt)}
                      </td>
                      <td className="py-2.5 pr-4">
                        <div className="font-mono text-xs font-medium">
                          {ret.branchCode}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {ret.branchName}
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs break-all text-foreground">
                        <div>{ret.originalSaleId}</div>
                        <div className="text-muted-foreground">
                          Return: {ret.id.slice(0, 8)}...
                        </div>
                      </td>
                      <td className="py-2.5 pr-4 text-xs">
                        <div className="text-foreground">{ret.reason}</div>
                        <div className="text-muted-foreground">{ret.actorLabel}</div>
                      </td>
                      <td className="py-2.5 pr-4">
                        <div className="space-y-1.5">
                          {ret.items.map((item) => (
                            <div
                              key={item.id}
                              className="flex flex-wrap items-center gap-2 text-xs"
                            >
                              <span className="font-mono font-medium">{item.sku}</span>
                              <span className="text-muted-foreground">
                                {item.productName} × {item.quantity} (
                                <span className="font-mono tabular-nums">
                                  {formatMinorUnits(
                                    item.refundAmountMinor,
                                    currencyMinorUnits,
                                    currencyCode,
                                  )}
                                </span>
                                )
                              </span>
                              <Badge
                                variant={
                                  item.condition === "RESTOCKABLE"
                                    ? "secondary"
                                    : "destructive"
                                }
                                className="font-mono text-[11px]"
                              >
                                {item.condition}
                              </Badge>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="py-2.5 text-right font-mono font-medium whitespace-nowrap tabular-nums">
                        {formatMinorUnits(
                          ret.totalRefundMinor,
                          currencyMinorUnits,
                          currencyCode,
                        )}
                      </td>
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
