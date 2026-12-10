"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Info,
  PackageCheck,
  Plus,
  ShieldAlert,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import {
  approvePurchaseOrderAction,
  cancelPurchaseOrderAction,
  createPurchaseOrderAction,
  recordGoodsReceiptAction,
  submitPurchaseOrderAction,
  upsertSupplierAction,
  upsertSupplierProductAction,
  type ProcurementLifecycleResult,
} from "@/app/actions/procurement";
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
import { formatMinorUnits, MAX_MINOR_UNITS } from "@/lib/money";
import {
  defaultUnitCostMinor,
  normalizePurchaseOrderLines,
  type ProcurementWorkspaceData,
  type PurchaseOrderLineInput,
  type PurchaseOrderView,
} from "@/lib/services/procurement";
import { cn } from "@/lib/utils";
import {
  PURCHASE_ORDER_STATUSES,
  type ActionResult,
  type PurchaseOrderStatus,
} from "@/types/database";

export interface ProcurementWorkspaceProps {
  data: ProcurementWorkspaceData;
  currencyCode: string;
  currencyMinorUnits: number;
  canManage: boolean;
  canReceive: boolean;
  initialReceiptIdempotencyKey: string;
  statusFilter: PurchaseOrderStatus | "ALL";
}

interface DraftLineState {
  key: string;
  productId: string;
  quantity: string;
  unitCostMinor: string;
}

const STATUS_FILTER_OPTIONS: ReadonlyArray<PurchaseOrderStatus | "ALL"> = [
  "ALL",
  ...PURCHASE_ORDER_STATUSES,
];

const SELECT_CLASS =
  "flex h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50";

function generateClientKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `ep-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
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

function buildProcurementHref(status: PurchaseOrderStatus | "ALL", page: number): string {
  const params = new URLSearchParams();
  if (status !== "ALL") {
    params.set("status", status);
  }
  if (page > 1) {
    params.set("page", String(page));
  }
  const qs = params.toString();
  return qs ? `/procurement?${qs}` : "/procurement";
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

function getStatusBadgeProps(status: PurchaseOrderStatus): {
  variant: "default" | "secondary" | "destructive" | "outline";
  className?: string;
} {
  switch (status) {
    case "DRAFT":
      return { variant: "outline" };
    case "PENDING_APPROVAL":
      return {
        variant: "secondary",
        className:
          "border-amber-500/30 bg-amber-500/10 text-amber-900 dark:text-amber-200",
      };
    case "APPROVED":
      return {
        variant: "secondary",
        className: "border-sky-500/30 bg-sky-500/10 text-sky-900 dark:text-sky-200",
      };
    case "PARTIALLY_RECEIVED":
      return {
        variant: "secondary",
        className:
          "border-indigo-500/30 bg-indigo-500/10 text-indigo-900 dark:text-indigo-200",
      };
    case "RECEIVED":
      return {
        variant: "secondary",
        className:
          "border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200",
      };
    case "REJECTED":
    case "CANCELLED":
      return { variant: "destructive" };
  }
}

export function ProcurementWorkspace({
  data,
  currencyCode,
  currencyMinorUnits,
  canManage,
  canReceive,
  initialReceiptIdempotencyKey,
  statusFilter,
}: ProcurementWorkspaceProps) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();

  const activeSuppliers = React.useMemo(
    () => data.suppliers.filter((supplier) => supplier.isActive),
    [data.suppliers],
  );
  const activeBranches = React.useMemo(
    () => data.branches.filter((branch) => branch.isActive),
    [data.branches],
  );
  const activeProducts = React.useMemo(() => data.productOptions, [data.productOptions]);

  const defaultSupplierId = activeSuppliers[0]?.id ?? "";
  const defaultBranchId = activeBranches[0]?.id ?? "";
  const defaultProductId = activeProducts[0]?.id ?? "";

  const defaultCostFor = React.useCallback(
    (supplierId: string, productId: string): string =>
      String(defaultUnitCostMinor(data.supplierProducts, supplierId, productId) ?? 0),
    [data.supplierProducts],
  );

  // Supplier directory form.
  const [supplierCode, setSupplierCode] = React.useState("");
  const [supplierName, setSupplierName] = React.useState("");
  const [leadTimeDays, setLeadTimeDays] = React.useState("0");
  const [contactNotes, setContactNotes] = React.useState("");

  // Supplier SKU cost mapping form.
  const [costSupplierId, setCostSupplierId] = React.useState(defaultSupplierId);
  const [costProductId, setCostProductId] = React.useState(defaultProductId);
  const [costMinor, setCostMinor] = React.useState(() =>
    defaultCostFor(defaultSupplierId, defaultProductId),
  );

  // Purchase order draft form.
  const [poSupplierId, setPoSupplierId] = React.useState(defaultSupplierId);
  const [poDestinationBranchId, setPoDestinationBranchId] =
    React.useState(defaultBranchId);
  const [poNextLineSeq, setPoNextLineSeq] = React.useState(2);
  const [poLines, setPoLines] = React.useState<DraftLineState[]>(() => [
    {
      key: "po-line-1",
      productId: defaultProductId,
      quantity: "1",
      unitCostMinor: defaultCostFor(defaultSupplierId, defaultProductId),
    },
  ]);

  // Status filter / pagination.
  const [filterDraft, setFilterDraft] = React.useState<PurchaseOrderStatus | "ALL">(
    statusFilter,
  );

  // Feedback and per-card state.
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [cardErrorById, setCardErrorById] = React.useState<Record<string, string>>({});
  const [rejectionReasonById, setRejectionReasonById] = React.useState<
    Record<string, string>
  >({});
  const [cancellationReasonById, setCancellationReasonById] = React.useState<
    Record<string, string>
  >({});

  // Goods receipt form.
  const [receiptIdempotencyKey, setReceiptIdempotencyKey] = React.useState(
    initialReceiptIdempotencyKey,
  );
  const [receiptPoId, setReceiptPoId] = React.useState("");
  const [receiptNotes, setReceiptNotes] = React.useState("");
  const [receiptQtyById, setReceiptQtyById] = React.useState<Record<string, string>>({});

  const effectiveSupplierId = activeSuppliers.some((s) => s.id === costSupplierId)
    ? costSupplierId
    : defaultSupplierId;
  const effectiveCostProductId = activeProducts.some((p) => p.id === costProductId)
    ? costProductId
    : defaultProductId;
  const effectivePoSupplierId = activeSuppliers.some((s) => s.id === poSupplierId)
    ? poSupplierId
    : defaultSupplierId;
  const effectivePoBranchId = activeBranches.some((b) => b.id === poDestinationBranchId)
    ? poDestinationBranchId
    : defaultBranchId;

  const receivableOrders = React.useMemo(
    () =>
      data.purchaseOrders.filter(
        (po) =>
          canReceive &&
          po.permissions.canReceive &&
          (po.status === "APPROVED" || po.status === "PARTIALLY_RECEIVED"),
      ),
    [data.purchaseOrders, canReceive],
  );
  const effectiveReceiptPoId = receivableOrders.some((po) => po.id === receiptPoId)
    ? receiptPoId
    : (receivableOrders[0]?.id ?? "");
  const selectedReceiptPo =
    receivableOrders.find((po) => po.id === effectiveReceiptPoId) ?? null;

  const resolvedPoLines = React.useMemo(
    () =>
      poLines.map((line) => ({
        ...line,
        effectiveProductId: activeProducts.some((p) => p.id === line.productId)
          ? line.productId
          : defaultProductId,
      })),
    [poLines, activeProducts, defaultProductId],
  );

  function clearFeedback() {
    setFeedback(null);
    setFormError(null);
  }

  function executeAction(params: {
    execute: () => Promise<ActionResult<ProcurementLifecycleResult>>;
    onSuccess: (result: ProcurementLifecycleResult) => void;
    onError: (message: string) => void;
  }) {
    clearFeedback();
    startTransition(async () => {
      try {
        const res = await params.execute();
        if (!res.ok) {
          params.onError(res.error.message);
          return;
        }
        params.onSuccess(res.data);
        router.refresh();
      } catch (error) {
        params.onError(
          error instanceof Error
            ? error.message
            : "Unexpected error updating procurement.",
        );
      }
    });
  }

  function handleCreateSupplier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearFeedback();

    if (!supplierCode.trim() || !supplierName.trim()) {
      setFormError("Supplier code and name are required.");
      return;
    }
    const lead = parseWholeInteger(leadTimeDays, 0, 3650);
    if (lead === null) {
      setFormError("Lead time must be a whole number of days between 0 and 3650.");
      return;
    }

    startTransition(async () => {
      try {
        const res = await upsertSupplierAction({
          supplierId: null,
          code: supplierCode,
          name: supplierName,
          leadTimeDays: lead,
          contactNotes,
          isActive: true,
        });
        if (!res.ok) {
          setFormError(res.error.message);
          return;
        }
        setFeedback(`Created supplier ${res.data.code}`);
        setSupplierCode("");
        setSupplierName("");
        setLeadTimeDays("0");
        setContactNotes("");
        router.refresh();
      } catch (error) {
        setFormError(
          error instanceof Error ? error.message : "Unexpected error creating supplier.",
        );
      }
    });
  }

  function handleCostSupplierChange(supplierId: string) {
    setCostSupplierId(supplierId);
    setCostMinor(defaultCostFor(supplierId, effectiveCostProductId));
    clearFeedback();
  }

  function handleCostProductChange(productId: string) {
    setCostProductId(productId);
    setCostMinor(defaultCostFor(effectiveSupplierId, productId));
    clearFeedback();
  }

  function handleSaveCost(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearFeedback();

    if (!effectiveSupplierId || !effectiveCostProductId) {
      setFormError("Select both a supplier and a SKU.");
      return;
    }
    const minor = parseWholeInteger(costMinor, 0, MAX_MINOR_UNITS);
    if (minor === null) {
      setFormError("Unit cost must be a non-negative whole minor amount.");
      return;
    }

    startTransition(async () => {
      try {
        const res = await upsertSupplierProductAction({
          supplierId: effectiveSupplierId,
          productId: effectiveCostProductId,
          defaultUnitCostMinor: minor,
          isPreferred: false,
          isActive: true,
        });
        if (!res.ok) {
          setFormError(res.error.message);
          return;
        }
        setFeedback("Saved supplier SKU cost");
        router.refresh();
      } catch (error) {
        setFormError(
          error instanceof Error
            ? error.message
            : "Unexpected error saving supplier cost.",
        );
      }
    });
  }

  function handlePoSupplierChange(supplierId: string) {
    setPoSupplierId(supplierId);
    setPoLines((prev) =>
      prev.map((line) => ({
        ...line,
        unitCostMinor: defaultCostFor(supplierId, line.productId),
      })),
    );
    clearFeedback();
  }

  function handleLineProductChange(key: string, productId: string) {
    setPoLines((prev) =>
      prev.map((line) =>
        line.key === key
          ? {
              ...line,
              productId,
              unitCostMinor: defaultCostFor(effectivePoSupplierId, productId),
            }
          : line,
      ),
    );
    clearFeedback();
  }

  function handleUpdateLine(
    key: string,
    patch: Partial<Pick<DraftLineState, "quantity" | "unitCostMinor">>,
  ) {
    setPoLines((prev) =>
      prev.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
    clearFeedback();
  }

  function handleAddLine() {
    if (poLines.length >= 200) {
      setFormError("Cannot exceed 200 line items per purchase order.");
      return;
    }
    const usedIds = new Set(resolvedPoLines.map((line) => line.effectiveProductId));
    const nextProduct =
      activeProducts.find((p) => !usedIds.has(p.id)) ?? activeProducts[0];
    setPoLines((prev) => [
      ...prev,
      {
        key: `po-line-${poNextLineSeq}`,
        productId: nextProduct?.id ?? "",
        quantity: "1",
        unitCostMinor: defaultCostFor(effectivePoSupplierId, nextProduct?.id ?? ""),
      },
    ]);
    setPoNextLineSeq((prev) => prev + 1);
    clearFeedback();
  }

  function handleRemoveLine(key: string) {
    if (poLines.length <= 1) return;
    setPoLines((prev) => prev.filter((line) => line.key !== key));
    clearFeedback();
  }

  function handleCreatePo(submitImmediately: boolean) {
    clearFeedback();

    if (!effectivePoSupplierId || !effectivePoBranchId) {
      setFormError("Select a supplier and a destination branch.");
      return;
    }

    const items: PurchaseOrderLineInput[] = [];
    for (const line of resolvedPoLines) {
      if (!line.effectiveProductId) {
        setFormError("Each line requires a valid SKU selection.");
        return;
      }
      const quantity = parseWholeInteger(line.quantity, 1, 1_000_000_000);
      const unitCostMinor = parseWholeInteger(line.unitCostMinor, 0, MAX_MINOR_UNITS);
      if (quantity === null) {
        setFormError(
          "Ordered quantity must be a whole integer between 1 and 1,000,000,000.",
        );
        return;
      }
      if (unitCostMinor === null) {
        setFormError("Unit cost must be a non-negative whole minor amount.");
        return;
      }
      items.push({ productId: line.effectiveProductId, quantity, unitCostMinor });
    }

    const normalized = normalizePurchaseOrderLines(items);
    if (!normalized.ok) {
      setFormError(normalized.message);
      return;
    }

    executeAction({
      execute: () =>
        createPurchaseOrderAction({
          supplierId: effectivePoSupplierId,
          destinationBranchId: effectivePoBranchId,
          items: normalized.items,
          submitImmediately,
        }),
      onSuccess: (result) => {
        setFeedback(
          submitImmediately
            ? `Created PO ${result.purchaseOrderId.slice(0, 8)} · Submitted PO`
            : `Created PO ${result.purchaseOrderId.slice(0, 8)}`,
        );
        const nextKey = poNextLineSeq + 1;
        setPoNextLineSeq(nextKey);
        setPoLines([
          {
            key: `po-line-${nextKey}`,
            productId: defaultProductId,
            quantity: "1",
            unitCostMinor: defaultCostFor(effectivePoSupplierId, defaultProductId),
          },
        ]);
      },
      onError: setFormError,
    });
  }

  function handleSubmitPo(po: PurchaseOrderView) {
    executeAction({
      execute: () => submitPurchaseOrderAction({ purchaseOrderId: po.id }),
      onSuccess: () => setFeedback("Submitted PO"),
      onError: (message) => setCardErrorById((prev) => ({ ...prev, [po.id]: message })),
    });
  }

  function handleApprovePo(po: PurchaseOrderView) {
    executeAction({
      execute: () =>
        approvePurchaseOrderAction({ purchaseOrderId: po.id, decision: true }),
      onSuccess: () => setFeedback("Approved PO"),
      onError: (message) => setCardErrorById((prev) => ({ ...prev, [po.id]: message })),
    });
  }

  function handleRejectPo(po: PurchaseOrderView) {
    const reason = (rejectionReasonById[po.id] ?? "").trim();
    if (!reason) {
      setCardErrorById((prev) => ({
        ...prev,
        [po.id]: "A rejection reason is required when declining a purchase order.",
      }));
      return;
    }
    executeAction({
      execute: () =>
        approvePurchaseOrderAction({
          purchaseOrderId: po.id,
          decision: false,
          reason,
        }),
      onSuccess: () => {
        setFeedback("Rejected PO");
        setRejectionReasonById((prev) => {
          const next = { ...prev };
          delete next[po.id];
          return next;
        });
      },
      onError: (message) => setCardErrorById((prev) => ({ ...prev, [po.id]: message })),
    });
  }

  function handleCancelPo(po: PurchaseOrderView) {
    const reason = (cancellationReasonById[po.id] ?? "").trim();
    if (!reason) {
      setCardErrorById((prev) => ({
        ...prev,
        [po.id]: "A cancellation reason is required.",
      }));
      return;
    }
    executeAction({
      execute: () => cancelPurchaseOrderAction({ purchaseOrderId: po.id, reason }),
      onSuccess: () => {
        setFeedback("Cancelled PO");
        setCancellationReasonById((prev) => {
          const next = { ...prev };
          delete next[po.id];
          return next;
        });
      },
      onError: (message) => setCardErrorById((prev) => ({ ...prev, [po.id]: message })),
    });
  }

  function handleSelectForReceipt(po: PurchaseOrderView) {
    setReceiptPoId(po.id);
    setReceiptQtyById({});
    setFormError(null);
    setCardErrorById((prev) => {
      const next = { ...prev };
      delete next[po.id];
      return next;
    });
  }

  function handleRecordReceipt(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearFeedback();

    if (!canReceive || !selectedReceiptPo) {
      setFormError("Select an approved purchase order to receive.");
      return;
    }

    const items: Array<{ purchaseOrderItemId: string; receivedQty: number }> = [];
    for (const item of selectedReceiptPo.items) {
      const raw = receiptQtyById[item.id] ?? "";
      if (!raw.trim()) continue;
      const qty = parseWholeInteger(raw, 1, 1_000_000_000);
      if (qty === null) {
        setFormError("Receipt quantities must be whole integers of at least 1.");
        return;
      }
      const remaining = item.orderedQty - item.receivedQty;
      if (qty > remaining) {
        setFormError(`Cannot receive more than ${remaining} unit(s) for ${item.sku}.`);
        return;
      }
      items.push({ purchaseOrderItemId: item.id, receivedQty: qty });
    }
    if (items.length === 0) {
      setFormError("Enter a received quantity for at least one line.");
      return;
    }

    const effectiveKey = receiptIdempotencyKey.trim() || generateClientKey();
    executeAction({
      execute: () =>
        recordGoodsReceiptAction({
          purchaseOrderId: selectedReceiptPo.id,
          items,
          notes: receiptNotes,
          idempotencyKey: effectiveKey,
        }),
      onSuccess: () => {
        setFeedback("Recorded goods receipt");
        setReceiptIdempotencyKey(generateClientKey());
        setReceiptQtyById({});
        setReceiptNotes("");
      },
      onError: setFormError,
    });
  }

  function goToPage(nextPage: number) {
    router.push(buildProcurementHref(statusFilter, nextPage));
  }

  return (
    <div className="min-w-0 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Procurement &amp; Supplier Control
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Internal supplier directory, supplier SKU costs, purchase orders, and partial
            goods receipts.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">Internal simulated suppliers</Badge>
          {!canManage ? <Badge variant="outline">Read-Only Management</Badge> : null}
          {!canReceive ? <Badge variant="outline">No Receipt Access</Badge> : null}
        </div>
      </div>

      {/* Policy note */}
      <section
        aria-label="Internal procurement policy"
        className="rounded-lg border border-amber-300 bg-amber-50/80 px-4 py-3 text-xs text-amber-950"
      >
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 size-4 shrink-0 text-amber-800" aria-hidden="true" />
          <p className="leading-relaxed font-medium">
            All purchase orders are internal-only simulated orders — no external vendor
            transmission or payment occurs. Approval enforces four-eyes separation, and
            goods receipts move stock into the destination branch only after approval.
          </p>
        </div>
      </section>

      {/* Success feedback */}
      {feedback ? (
        <Card role="status" className="min-w-0 border-emerald-500/40 bg-emerald-500/5">
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                <CardTitle className="text-base">{feedback}</CardTitle>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setFeedback(null)}
              >
                Dismiss
              </Button>
            </div>
          </CardHeader>
        </Card>
      ) : null}

      {/* Form-level error */}
      {formError ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          {formError}
        </div>
      ) : null}

      {/* Status filter */}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          router.push(buildProcurementHref(filterDraft, 1));
        }}
        className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-card p-3"
      >
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="procurement-status-filter">Status Filter</Label>
          <select
            id="procurement-status-filter"
            aria-label="Status Filter"
            value={filterDraft}
            onChange={(event) =>
              setFilterDraft(event.target.value as PurchaseOrderStatus | "ALL")
            }
            className={cn(SELECT_CLASS, "min-w-44")}
          >
            {STATUS_FILTER_OPTIONS.map((status) => (
              <option key={status} value={status}>
                {status}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit">Filter</Button>
      </form>

      {/* Internal Supplier Directory */}
      <Card role="region" aria-label="Internal Supplier Directory" className="min-w-0">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            Internal Supplier Directory
          </CardTitle>
          <CardDescription>
            Create or update internal simulated suppliers used by purchase orders.
          </CardDescription>
        </CardHeader>
        <CardContent className="min-w-0 space-y-4">
          {canManage ? (
            <form onSubmit={handleCreateSupplier} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="supplier-code">Supplier Code</Label>
                  <Input
                    id="supplier-code"
                    value={supplierCode}
                    onChange={(event) => {
                      setSupplierCode(event.target.value);
                      clearFeedback();
                    }}
                    maxLength={32}
                    required
                    disabled={!canManage || isPending}
                    placeholder="SUP-01"
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="supplier-name">Supplier Name</Label>
                  <Input
                    id="supplier-name"
                    value={supplierName}
                    onChange={(event) => {
                      setSupplierName(event.target.value);
                      clearFeedback();
                    }}
                    maxLength={120}
                    required
                    disabled={!canManage || isPending}
                    placeholder="Internal Supply Co."
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="supplier-lead-time">Lead Time (Days)</Label>
                  <Input
                    id="supplier-lead-time"
                    type="number"
                    min={0}
                    max={3650}
                    step={1}
                    value={leadTimeDays}
                    onChange={(event) => {
                      setLeadTimeDays(event.target.value);
                      clearFeedback();
                    }}
                    className="tabular-nums"
                    disabled={!canManage || isPending}
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="supplier-contact-notes">Contact Notes</Label>
                  <Input
                    id="supplier-contact-notes"
                    value={contactNotes}
                    onChange={(event) => {
                      setContactNotes(event.target.value);
                      clearFeedback();
                    }}
                    maxLength={1000}
                    disabled={!canManage || isPending}
                    placeholder="Optional contact details"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" disabled={!canManage || isPending}>
                  Create Supplier
                </Button>
                {!canManage ? (
                  <span className="text-xs text-muted-foreground">
                    Your role cannot manage suppliers.
                  </span>
                ) : null}
              </div>
            </form>
          ) : (
            <p className="text-sm text-muted-foreground">
              Your role can view the supplier directory but cannot manage suppliers.
            </p>
          )}

          {data.suppliers.length > 0 ? (
            <div className="min-w-0 overflow-x-auto">
              <table className="w-full min-w-[420px] border-collapse text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs tracking-wide text-muted-foreground uppercase">
                    <th className="py-2 pr-4 font-medium">Code</th>
                    <th className="py-2 pr-4 font-medium">Name</th>
                    <th className="py-2 pr-4 text-right font-medium">Lead Time (Days)</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {data.suppliers.map((supplier) => (
                    <tr key={supplier.id}>
                      <td className="py-2 pr-4 font-mono text-xs font-medium text-foreground">
                        {supplier.code}
                      </td>
                      <td className="py-2 pr-4 text-xs text-foreground">
                        {supplier.name}
                      </td>
                      <td className="py-2 pr-4 text-right font-mono text-xs tabular-nums">
                        {supplier.leadTimeDays}
                      </td>
                      <td className="py-2 text-xs">
                        <Badge variant={supplier.isActive ? "secondary" : "outline"}>
                          {supplier.isActive ? "ACTIVE" : "INACTIVE"}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              No suppliers have been created yet.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Supplier SKU Cost Mapping */}
      <Card role="region" aria-label="Supplier SKU Cost Mapping" className="min-w-0">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            Supplier SKU Cost Mapping
          </CardTitle>
          <CardDescription>
            Set the default internal unit cost for a supplier and catalog SKU pair.
          </CardDescription>
        </CardHeader>
        <CardContent className="min-w-0">
          {!canManage ? (
            <p className="text-sm text-muted-foreground">
              Your role cannot manage supplier SKU costs.
            </p>
          ) : activeSuppliers.length === 0 || activeProducts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Create an active supplier and at least one active catalog SKU first.
            </p>
          ) : (
            <form onSubmit={handleSaveCost} className="space-y-3">
              <div className="grid gap-3 md:grid-cols-3">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="cost-supplier">Supplier</Label>
                  <select
                    id="cost-supplier"
                    aria-label="Supplier"
                    value={effectiveSupplierId}
                    onChange={(event) => handleCostSupplierChange(event.target.value)}
                    className={SELECT_CLASS}
                    disabled={!canManage || isPending}
                  >
                    {activeSuppliers.map((supplier) => (
                      <option key={supplier.id} value={supplier.id}>
                        {supplier.code} · {supplier.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="cost-sku">SKU</Label>
                  <select
                    id="cost-sku"
                    aria-label="SKU"
                    value={effectiveCostProductId}
                    onChange={(event) => handleCostProductChange(event.target.value)}
                    className={SELECT_CLASS}
                    disabled={!canManage || isPending}
                  >
                    {activeProducts.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.sku} · {product.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="cost-minor">Unit Cost (Minor Units)</Label>
                  <Input
                    id="cost-minor"
                    type="number"
                    min={0}
                    step={1}
                    value={costMinor}
                    onChange={(event) => {
                      setCostMinor(event.target.value);
                      clearFeedback();
                    }}
                    className="tabular-nums"
                    disabled={!canManage || isPending}
                  />
                </div>
              </div>
              <Button type="submit" disabled={!canManage || isPending}>
                Save Supplier Cost
              </Button>
            </form>
          )}
        </CardContent>
      </Card>

      {/* Create Internal Purchase Order */}
      <Card role="region" aria-label="Create Internal Purchase Order" className="min-w-0">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            Create Internal Purchase Order
          </CardTitle>
          <CardDescription>
            Draft an internal PO with supplier cost defaults, or create and submit it for
            approval in one step.
          </CardDescription>
        </CardHeader>
        <CardContent className="min-w-0">
          {!canManage ? (
            <p className="text-sm text-muted-foreground">
              Your role cannot create purchase orders. Existing orders remain visible
              below in your branch scope.
            </p>
          ) : activeSuppliers.length === 0 ||
            activeBranches.length === 0 ||
            activeProducts.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              An active supplier, destination branch, and catalog SKU are required to
              create a purchase order.
            </p>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                handleCreatePo(true);
              }}
              className="space-y-4"
            >
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="po-supplier">Supplier</Label>
                  <select
                    id="po-supplier"
                    aria-label="Supplier"
                    value={effectivePoSupplierId}
                    onChange={(event) => handlePoSupplierChange(event.target.value)}
                    className={SELECT_CLASS}
                    disabled={!canManage || isPending}
                  >
                    {activeSuppliers.map((supplier) => (
                      <option key={supplier.id} value={supplier.id}>
                        {supplier.code} · {supplier.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="po-destination-branch">Destination Branch</Label>
                  <select
                    id="po-destination-branch"
                    aria-label="Destination Branch"
                    value={effectivePoBranchId}
                    onChange={(event) => {
                      setPoDestinationBranchId(event.target.value);
                      clearFeedback();
                    }}
                    className={SELECT_CLASS}
                    disabled={!canManage || isPending}
                  >
                    {activeBranches.map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {branch.code} · {branch.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">
                    Purchase Order Lines
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!canManage || isPending}
                    onClick={handleAddLine}
                  >
                    <Plus className="mr-1 size-3.5" aria-hidden="true" />
                    Add SKU line
                  </Button>
                </div>

                {resolvedPoLines.map((line, index) => {
                  const skuLabel = index === 0 ? "SKU" : `SKU (Line ${index + 1})`;
                  const qtyLabel =
                    index === 0
                      ? "Ordered Quantity"
                      : `Ordered Quantity (Line ${index + 1})`;
                  const costLabel =
                    index === 0 ? "Unit Cost" : `Unit Cost (Line ${index + 1})`;
                  return (
                    <div
                      key={line.key}
                      className="min-w-0 rounded-lg border border-border bg-muted/20 p-3"
                    >
                      <div className="grid gap-3 md:grid-cols-12 md:items-end">
                        <div className="min-w-0 space-y-1.5 md:col-span-5">
                          <Label htmlFor={`po-sku-${line.key}`}>{skuLabel}</Label>
                          <select
                            id={`po-sku-${line.key}`}
                            aria-label={skuLabel}
                            value={line.effectiveProductId}
                            onChange={(event) =>
                              handleLineProductChange(line.key, event.target.value)
                            }
                            className={SELECT_CLASS}
                            disabled={!canManage || isPending}
                          >
                            {activeProducts.map((product) => (
                              <option key={product.id} value={product.id}>
                                {product.sku} · {product.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="min-w-0 space-y-1.5 md:col-span-2">
                          <Label htmlFor={`po-qty-${line.key}`}>{qtyLabel}</Label>
                          <Input
                            id={`po-qty-${line.key}`}
                            aria-label={qtyLabel}
                            type="number"
                            min={1}
                            max={1000000000}
                            step={1}
                            value={line.quantity}
                            onChange={(event) =>
                              handleUpdateLine(line.key, { quantity: event.target.value })
                            }
                            className="tabular-nums"
                            disabled={!canManage || isPending}
                          />
                        </div>
                        <div className="min-w-0 space-y-1.5 md:col-span-3">
                          <Label htmlFor={`po-cost-${line.key}`}>{costLabel}</Label>
                          <Input
                            id={`po-cost-${line.key}`}
                            aria-label={costLabel}
                            type="number"
                            min={0}
                            step={1}
                            value={line.unitCostMinor}
                            onChange={(event) =>
                              handleUpdateLine(line.key, {
                                unitCostMinor: event.target.value,
                              })
                            }
                            className="tabular-nums"
                            disabled={!canManage || isPending}
                          />
                        </div>
                        <div className="flex items-center justify-end md:col-span-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={!canManage || isPending || poLines.length <= 1}
                            onClick={() => handleRemoveLine(line.key)}
                          >
                            <Trash2 className="mr-1 size-3.5" aria-hidden="true" />
                            Remove line
                          </Button>
                        </div>
                      </div>
                      <p className="mt-2 text-xs text-muted-foreground">
                        Unit cost is entered in minor units; defaults to the supplier SKU
                        cost.
                      </p>
                    </div>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={!canManage || isPending}
                  onClick={() => handleCreatePo(false)}
                >
                  Create Purchase Order
                </Button>
                <Button type="submit" disabled={!canManage || isPending}>
                  Create &amp; Submit Order
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* Purchase Orders */}
      <section aria-label="Purchase Orders" className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            Purchase Orders
          </h2>
          <p className="text-xs text-muted-foreground tabular-nums">
            Showing {data.purchaseOrders.length} of {data.totalCount} order(s) · Page{" "}
            {data.page} of {data.totalPages}
          </p>
        </div>

        {data.purchaseOrders.length === 0 ? (
          <Card className="min-w-0">
            <CardContent className="py-8">
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                {statusFilter === "ALL"
                  ? "No purchase orders recorded in this branch scope yet."
                  : `No purchase orders with status ${statusFilter} in this branch scope.`}
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {data.purchaseOrders.map((po) => {
              const statusBadge = getStatusBadgeProps(po.status);
              const permissions = po.permissions;
              const thisCardError = cardErrorById[po.id];
              const rejectionReason = rejectionReasonById[po.id] ?? "";
              const cancellationReason = cancellationReasonById[po.id] ?? "";

              return (
                <Card key={po.id} data-testid="po-card" className="min-w-0">
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <CardTitle className="text-base">
                            PO #{po.id.slice(0, 8)}
                          </CardTitle>
                          <span className="font-mono text-sm font-medium text-foreground">
                            {po.supplierCode} -&gt; {po.destinationBranchCode}
                          </span>
                          <Badge
                            variant={statusBadge.variant}
                            className={cn("font-mono", statusBadge.className)}
                          >
                            {po.status}
                          </Badge>
                          <Badge variant="outline" className="font-mono">
                            v{po.version}
                          </Badge>
                          {po.isInternalOnly ? (
                            <Badge variant="outline">Internal</Badge>
                          ) : null}
                        </div>
                        <CardDescription className="space-y-0.5 text-xs">
                          <div className="break-words">
                            {po.supplierName} · {po.destinationBranchName}
                          </div>
                          <div className="font-mono break-all">ID: {po.id}</div>
                        </CardDescription>
                      </div>
                      <div className="text-right text-xs text-muted-foreground">
                        <div className="font-medium text-foreground">
                          Total:{" "}
                          <span className="font-mono tabular-nums">
                            {formatMinorUnits(
                              po.totalMinor,
                              po.currencyMinorUnits,
                              po.currencyCode,
                            )}
                          </span>
                        </div>
                        <div className="font-mono">
                          Created: {formatUtcTimestamp(po.createdAt)}
                        </div>
                        <div className="font-mono">
                          Updated: {formatUtcTimestamp(po.updatedAt)}
                        </div>
                      </div>
                    </div>
                  </CardHeader>

                  <CardContent className="min-w-0 space-y-4">
                    <div className="grid gap-1.5 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs sm:grid-cols-2">
                      <div className="min-w-0 break-words">
                        <span className="text-muted-foreground">Created by: </span>
                        <span className="font-medium text-foreground">
                          {po.createdByLabel}
                        </span>
                      </div>
                      {po.approvedByLabel ? (
                        <div className="min-w-0 break-words">
                          <span className="text-muted-foreground">Approved by: </span>
                          <span className="font-medium text-foreground">
                            {po.approvedByLabel}
                          </span>
                        </div>
                      ) : null}
                      {po.rejectionReason ? (
                        <div className="min-w-0 break-words sm:col-span-2">
                          <span className="text-muted-foreground">
                            Rejection reason:{" "}
                          </span>
                          <span className="font-medium text-destructive">
                            {po.rejectionReason}
                          </span>
                        </div>
                      ) : null}
                      {po.cancellationReason ? (
                        <div className="min-w-0 break-words sm:col-span-2">
                          <span className="text-muted-foreground">
                            Cancellation reason:{" "}
                          </span>
                          <span className="font-medium text-destructive">
                            {po.cancellationReason}
                          </span>
                        </div>
                      ) : null}
                      <div className="min-w-0 font-mono text-muted-foreground sm:col-span-2">
                        Goods receipts: {po.receiptCount} · Supplier: {po.supplierCode} ·
                        Destination: {po.destinationBranchCode}
                      </div>
                    </div>

                    {/* Line items */}
                    <div className="min-w-0 overflow-x-auto">
                      <table className="w-full min-w-[520px] border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-border text-left text-xs tracking-wide text-muted-foreground uppercase">
                            <th className="py-2 pr-4 font-medium">SKU</th>
                            <th className="py-2 pr-4 font-medium">Product</th>
                            <th className="py-2 pr-4 text-right font-medium">Ordered</th>
                            <th className="py-2 pr-4 text-right font-medium">Received</th>
                            <th className="py-2 pr-4 text-right font-medium">
                              Unit Cost
                            </th>
                            <th className="py-2 text-right font-medium">Line Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/70">
                          {po.items.map((item) => (
                            <tr key={item.id}>
                              <td className="py-2 pr-4 font-mono text-xs font-medium text-foreground">
                                {item.sku}
                              </td>
                              <td className="py-2 pr-4 text-xs text-foreground">
                                {item.productName}
                              </td>
                              <td className="py-2 pr-4 text-right font-mono text-xs tabular-nums">
                                {item.orderedQty}
                              </td>
                              <td className="py-2 pr-4 text-right font-mono text-xs tabular-nums">
                                {item.receivedQty}
                              </td>
                              <td className="py-2 pr-4 text-right font-mono text-xs tabular-nums">
                                {formatMinorUnits(
                                  item.unitCostMinor,
                                  po.currencyMinorUnits,
                                  po.currencyCode,
                                )}
                              </td>
                              <td className="py-2 text-right font-mono text-xs tabular-nums">
                                {formatMinorUnits(
                                  item.lineTotalMinor,
                                  po.currencyMinorUnits,
                                  po.currencyCode,
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {permissions.approveBlockedBySelfApproval ? (
                      <div className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                        <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
                        <span>
                          Four-eyes rule: creator/editor cannot approve own purchase order
                        </span>
                      </div>
                    ) : null}

                    {thisCardError ? (
                      <div
                        role="alert"
                        className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                      >
                        {thisCardError}
                      </div>
                    ) : null}

                    {(canManage &&
                      (permissions.canSubmit ||
                        permissions.canApprove ||
                        permissions.canReject ||
                        permissions.canCancel)) ||
                    (canReceive && permissions.canReceive) ? (
                      <div className="space-y-3 border-t border-border pt-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {canManage && permissions.canSubmit ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleSubmitPo(po)}
                            >
                              Submit Order
                            </Button>
                          ) : null}
                          {canManage && permissions.canApprove ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleApprovePo(po)}
                            >
                              Approve Order
                            </Button>
                          ) : null}
                          {canReceive && permissions.canReceive ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isPending}
                              onClick={() => handleSelectForReceipt(po)}
                            >
                              <PackageCheck
                                className="mr-1 size-3.5"
                                aria-hidden="true"
                              />
                              Receive
                            </Button>
                          ) : null}
                        </div>

                        {canManage &&
                        (permissions.canApprove || permissions.canReject) ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="min-w-0 flex-1 space-y-1.5 sm:max-w-sm">
                              <Label htmlFor={`po-reject-reason-${po.id}`}>
                                Rejection Reason
                              </Label>
                              <Input
                                id={`po-reject-reason-${po.id}`}
                                value={rejectionReason}
                                maxLength={1000}
                                placeholder="Required to reject this order"
                                disabled={isPending}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setRejectionReasonById((prev) => ({
                                    ...prev,
                                    [po.id]: value,
                                  }));
                                  if (cardErrorById[po.id]) {
                                    setCardErrorById((prev) => {
                                      const next = { ...prev };
                                      delete next[po.id];
                                      return next;
                                    });
                                  }
                                }}
                              />
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={isPending}
                              onClick={() => handleRejectPo(po)}
                            >
                              Reject Order
                            </Button>
                          </div>
                        ) : null}

                        {canManage && permissions.canCancel ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="min-w-0 flex-1 space-y-1.5 sm:max-w-sm">
                              <Label htmlFor={`po-cancel-reason-${po.id}`}>
                                Cancellation Reason
                              </Label>
                              <Input
                                id={`po-cancel-reason-${po.id}`}
                                value={cancellationReason}
                                maxLength={1000}
                                placeholder="Required to cancel this order"
                                disabled={isPending}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setCancellationReasonById((prev) => ({
                                    ...prev,
                                    [po.id]: value,
                                  }));
                                  if (cardErrorById[po.id]) {
                                    setCardErrorById((prev) => {
                                      const next = { ...prev };
                                      delete next[po.id];
                                      return next;
                                    });
                                  }
                                }}
                              />
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isPending}
                              onClick={() => handleCancelPo(po)}
                            >
                              Cancel Order
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        {data.totalPages > 1 ? (
          <div className="flex items-center justify-between border-t border-border pt-4">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={data.page <= 1}
              onClick={() => goToPage(data.page - 1)}
            >
              Previous
            </Button>
            <span className="text-xs text-muted-foreground tabular-nums">
              Page {data.page} of {data.totalPages}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={data.page >= data.totalPages}
              onClick={() => goToPage(data.page + 1)}
            >
              Next
            </Button>
          </div>
        ) : null}
      </section>

      {/* Receive Goods */}
      <Card role="region" aria-label="Receive Goods" className="min-w-0">
        <CardHeader>
          <CardTitle role="heading" aria-level={2}>
            Receive Goods
          </CardTitle>
          <CardDescription>
            Record partial or complete receipts against approved purchase orders.
            Remaining quantities are enforced per line.
          </CardDescription>
        </CardHeader>
        <CardContent className="min-w-0">
          {!canReceive ? (
            <p className="text-sm text-muted-foreground">
              Your role does not have goods receipt access.
            </p>
          ) : receivableOrders.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No approved or partially received purchase orders are available for receipt
              in this branch scope.
            </p>
          ) : (
            <form onSubmit={handleRecordReceipt} className="space-y-4">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="receipt-po">Purchase Order</Label>
                <select
                  id="receipt-po"
                  aria-label="Purchase Order"
                  value={effectiveReceiptPoId}
                  onChange={(event) => {
                    setReceiptPoId(event.target.value);
                    setReceiptQtyById({});
                    clearFeedback();
                  }}
                  className={SELECT_CLASS}
                  disabled={isPending}
                >
                  {receivableOrders.map((po) => (
                    <option key={po.id} value={po.id}>
                      #{po.id.slice(0, 8)} · {po.supplierCode} ·{" "}
                      {po.destinationBranchCode} · {po.status}
                    </option>
                  ))}
                </select>
              </div>

              {selectedReceiptPo ? (
                <div className="space-y-3">
                  {selectedReceiptPo.items.map((item) => {
                    const remaining = item.orderedQty - item.receivedQty;
                    if (remaining <= 0) return null;
                    return (
                      <div
                        key={item.id}
                        className="grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_160px]"
                      >
                        <div className="min-w-0 space-y-1.5">
                          <Label htmlFor={`receipt-qty-${item.id}`}>
                            Receive quantity · {item.sku}
                          </Label>
                          <p className="text-xs text-muted-foreground">
                            {item.productName} · Remaining {remaining} of{" "}
                            {item.orderedQty}
                          </p>
                        </div>
                        <Input
                          id={`receipt-qty-${item.id}`}
                          aria-label={`Receive quantity for ${item.sku}`}
                          type="number"
                          min={1}
                          max={remaining}
                          step={1}
                          value={receiptQtyById[item.id] ?? ""}
                          onChange={(event) => {
                            const value = event.target.value;
                            setReceiptQtyById((prev) => ({ ...prev, [item.id]: value }));
                            clearFeedback();
                          }}
                          className="tabular-nums"
                          disabled={isPending}
                          placeholder="0"
                        />
                      </div>
                    );
                  })}
                  {selectedReceiptPo.items.every(
                    (item) => item.orderedQty - item.receivedQty <= 0,
                  ) ? (
                    <p className="text-sm text-muted-foreground">
                      All lines on this purchase order have already been fully received.
                    </p>
                  ) : null}
                </div>
              ) : null}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="receipt-notes">Receipt Notes</Label>
                  <Input
                    id="receipt-notes"
                    value={receiptNotes}
                    onChange={(event) => {
                      setReceiptNotes(event.target.value);
                      clearFeedback();
                    }}
                    maxLength={1000}
                    disabled={isPending}
                    placeholder="Optional delivery notes"
                  />
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor="receipt-idempotency-key">Idempotency Key</Label>
                  <Input
                    id="receipt-idempotency-key"
                    value={receiptIdempotencyKey}
                    onChange={(event) => {
                      setReceiptIdempotencyKey(event.target.value);
                      clearFeedback();
                    }}
                    minLength={8}
                    maxLength={200}
                    required
                    disabled={isPending}
                    className="font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" disabled={isPending}>
                  <PackageCheck className="mr-1 size-3.5" aria-hidden="true" />
                  Record Goods Receipt
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={isPending}
                  onClick={() => setReceiptIdempotencyKey(generateClientKey())}
                >
                  Rotate key
                </Button>
                {!selectedReceiptPo?.items.some(
                  (item) => item.orderedQty - item.receivedQty > 0,
                ) ? (
                  <span className="text-xs text-muted-foreground">
                    Enter at least one receipt quantity.
                  </span>
                ) : null}
              </div>
            </form>
          )}
        </CardContent>
      </Card>

      {/* Branch scope note */}
      <section
        aria-label="Procurement branch scope"
        className="flex items-start gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground"
      >
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          Purchase orders are scoped by destination branch. Actions are enforced
          server-side; currency shown is {currencyCode} ({currencyMinorUnits} minor
          units).
        </span>
      </section>
    </div>
  );
}
