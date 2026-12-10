"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeftRight,
  CheckCircle2,
  Info,
  PackageCheck,
  Plus,
  ShieldAlert,
  Trash2,
  TriangleAlert,
  Truck,
} from "lucide-react";
import {
  approveTransferAction,
  cancelTransferAction,
  createTransferAction,
  dispatchTransferAction,
  receiveTransferAction,
  submitTransferAction,
  type TransferLifecycleResult,
} from "@/app/actions/transfers";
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
import {
  normalizeTransferDraftLines,
  type TransferProductOption,
  type TransfersWorkspaceData,
  type TransferView,
} from "@/lib/services/transfers";
import { cn } from "@/lib/utils";
import {
  ROLE_LABELS,
  TRANSFER_STATUSES,
  type ActionResult,
  type BranchSummary,
  type TransferStatus,
  type UserRole,
} from "@/types/database";

export interface TransfersWorkspaceProps {
  role: UserRole;
  userId: string;
  activeBranchId: string;
  assignedBranchIds: string[];
  allOrgBranches: BranchSummary[];
  productOptions: TransferProductOption[];
  workspace: TransfersWorkspaceData;
  statusFilter: TransferStatus | "ALL";
  canCreateTransfer: boolean;
}

interface DraftLineState {
  key: string;
  productId: string;
  quantity: string;
}

interface ActionBannerState {
  actionLabel: string;
  transferId: string;
  status: TransferStatus;
  version: number;
  ledgerEntryCount: number | null;
}

interface CardErrorState {
  transferId: string;
  message: string;
}

const STATUS_FILTER_OPTIONS: ReadonlyArray<TransferStatus | "ALL"> = [
  "ALL",
  ...TRANSFER_STATUSES,
];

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

function buildTransfersHref(status: TransferStatus | "ALL", page: number): string {
  const params = new URLSearchParams();
  if (status !== "ALL") {
    params.set("status", status);
  }
  if (page > 1) {
    params.set("page", String(page));
  }
  const qs = params.toString();
  return qs ? `/transfers?${qs}` : "/transfers";
}

function getStatusBadgeProps(status: TransferStatus): {
  variant: "default" | "secondary" | "destructive" | "outline";
  className?: string;
} {
  switch (status) {
    case "DRAFT":
      return { variant: "outline" };
    case "REQUESTED":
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
    case "DISPATCHED":
      return { variant: "default" };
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

export function TransfersWorkspace({
  role,
  userId,
  activeBranchId,
  assignedBranchIds,
  allOrgBranches,
  productOptions,
  workspace,
  statusFilter,
  canCreateTransfer,
}: TransfersWorkspaceProps) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();

  const branchMap = React.useMemo(
    () => new Map(allOrgBranches.map((b) => [b.id, b])),
    [allOrgBranches],
  );
  const productMap = React.useMemo(
    () => new Map(productOptions.map((p) => [p.id, p])),
    [productOptions],
  );

  const defaultSourceBranchId = React.useMemo(() => {
    if (role === "branch_manager") {
      const firstAssignedId = assignedBranchIds[0];
      if (firstAssignedId && allOrgBranches.some((b) => b.id === firstAssignedId)) {
        return firstAssignedId;
      }
      const anyAssigned = assignedBranchIds.find((id) =>
        allOrgBranches.some((b) => b.id === id),
      );
      if (anyAssigned) {
        return anyAssigned;
      }
    } else if (
      activeBranchId !== "all" &&
      allOrgBranches.some((b) => b.id === activeBranchId)
    ) {
      return activeBranchId;
    }
    return allOrgBranches[0]?.id ?? "";
  }, [role, assignedBranchIds, activeBranchId, allOrgBranches]);

  const defaultDestBranchId = React.useMemo(() => {
    return (
      allOrgBranches.find((b) => b.id !== defaultSourceBranchId)?.id ??
      allOrgBranches[0]?.id ??
      ""
    );
  }, [allOrgBranches, defaultSourceBranchId]);

  const [sourceBranchId, setSourceBranchId] = React.useState(defaultSourceBranchId);
  const [destinationBranchId, setDestinationBranchId] =
    React.useState(defaultDestBranchId);
  const [nextLineSeq, setNextLineSeq] = React.useState(2);
  const [lines, setLines] = React.useState<DraftLineState[]>(() => [
    {
      key: "line-1",
      productId: productOptions[0]?.id ?? "",
      quantity: "1",
    },
  ]);

  const [createError, setCreateError] = React.useState<string | null>(null);
  const [cardError, setCardError] = React.useState<CardErrorState | null>(null);
  const [lastActionResult, setLastActionResult] =
    React.useState<ActionBannerState | null>(null);

  const [decisionReasonById, setDecisionReasonById] = React.useState<
    Record<string, string>
  >({});
  const [cancelReasonById, setCancelReasonById] = React.useState<Record<string, string>>(
    {},
  );
  const [attemptKeys, setAttemptKeys] = React.useState<Record<string, string>>({});

  const effectiveSourceBranchId = allOrgBranches.some((b) => b.id === sourceBranchId)
    ? sourceBranchId
    : defaultSourceBranchId;
  const effectiveDestBranchId = allOrgBranches.some((b) => b.id === destinationBranchId)
    ? destinationBranchId
    : defaultDestBranchId;

  const hasSourceAccessForDraft =
    role !== "branch_manager" || assignedBranchIds.includes(effectiveSourceBranchId);
  const branchManagerHasEitherSide =
    role !== "branch_manager" ||
    assignedBranchIds.includes(effectiveSourceBranchId) ||
    assignedBranchIds.includes(effectiveDestBranchId);
  const sameBranchSelected =
    Boolean(effectiveSourceBranchId) && effectiveSourceBranchId === effectiveDestBranchId;

  const resolvedLines = React.useMemo(() => {
    return lines.map((line) => {
      const effectiveProductId = productMap.has(line.productId)
        ? line.productId
        : (productOptions[0]?.id ?? "");
      const product = productMap.get(effectiveProductId) ?? null;
      const parsedQty = parseWholeInteger(line.quantity, 1, 1_000_000_000);
      const rawAvailable = product
        ? product.availableByBranchId[effectiveSourceBranchId]
        : undefined;
      return {
        ...line,
        effectiveProductId,
        product,
        parsedQty,
        rawAvailable,
      };
    });
  }, [lines, productMap, productOptions, effectiveSourceBranchId]);

  function getOrCreateAttemptKey(scopeKey: string): string {
    const existing = attemptKeys[scopeKey];
    if (existing) return existing;
    const created = generateClientKey();
    setAttemptKeys((prev) => ({ ...prev, [scopeKey]: created }));
    return created;
  }

  function clearAttemptKey(scopeKey: string) {
    setAttemptKeys((prev) => {
      if (!(scopeKey in prev)) return prev;
      const next = { ...prev };
      delete next[scopeKey];
      return next;
    });
  }

  function handleAddLine() {
    if (lines.length >= 200) {
      setCreateError("Cannot exceed 200 line items per transfer.");
      return;
    }
    const usedIds = new Set(resolvedLines.map((line) => line.effectiveProductId));
    const nextProd = productOptions.find((p) => !usedIds.has(p.id)) ?? productOptions[0];
    setLines((prev) => [
      ...prev,
      {
        key: `line-${nextLineSeq}`,
        productId: nextProd?.id ?? "",
        quantity: "1",
      },
    ]);
    setNextLineSeq((prev) => prev + 1);
    setCreateError(null);
  }

  function handleRemoveLine(key: string) {
    if (lines.length <= 1) return;
    setLines((prev) => prev.filter((line) => line.key !== key));
    setCreateError(null);
  }

  function handleUpdateLine(
    key: string,
    patch: Partial<Pick<DraftLineState, "productId" | "quantity">>,
  ) {
    setLines((prev) =>
      prev.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
    setCreateError(null);
  }

  function handleCreateTransfer(submitImmediately: boolean) {
    setCreateError(null);
    setCardError(null);

    if (!effectiveSourceBranchId || !effectiveDestBranchId) {
      setCreateError("Select both a source branch and a destination branch.");
      return;
    }

    if (effectiveSourceBranchId === effectiveDestBranchId) {
      setCreateError("Source and destination branches must differ.");
      return;
    }

    if (!branchManagerHasEitherSide) {
      setCreateError(
        "Branch managers must hold access to the source or destination branch.",
      );
      return;
    }

    const draftItems: Array<{ productId: string; quantity: number }> = [];
    for (const line of resolvedLines) {
      if (!line.effectiveProductId) {
        setCreateError("Each line requires a valid SKU selection.");
        return;
      }
      if (line.parsedQty === null) {
        setCreateError(
          "Transfer quantity must be a whole integer between 1 and 1,000,000,000.",
        );
        return;
      }
      draftItems.push({
        productId: line.effectiveProductId,
        quantity: line.parsedQty,
      });
    }

    const normalized = normalizeTransferDraftLines(draftItems);
    if (!normalized.ok) {
      setCreateError(normalized.message);
      return;
    }

    startTransition(async () => {
      try {
        const res = await createTransferAction({
          sourceBranchId: effectiveSourceBranchId,
          destinationBranchId: effectiveDestBranchId,
          items: normalized.items,
          submitImmediately,
        });

        if (!res.ok) {
          setCreateError(res.error.message);
          return;
        }

        setLastActionResult({
          actionLabel: submitImmediately
            ? "Transfer Created & Submitted"
            : "Transfer Draft Saved",
          transferId: res.data.transferId,
          status: res.data.status,
          version: res.data.version,
          ledgerEntryCount: res.data.ledgerEntryIds?.length ?? null,
        });
        setLines([
          {
            key: `line-${nextLineSeq}`,
            productId: productOptions[0]?.id ?? "",
            quantity: "1",
          },
        ]);
        setNextLineSeq((prev) => prev + 1);
        router.refresh();
      } catch (error) {
        setCreateError(
          error instanceof Error ? error.message : "Unexpected error creating transfer.",
        );
      }
    });
  }

  function runCardLifecycleAction(params: {
    transferId: string;
    actionLabel: string;
    execute: () => Promise<ActionResult<TransferLifecycleResult>>;
    onSuccess?: () => void;
  }) {
    setCreateError(null);
    setCardError(null);

    startTransition(async () => {
      try {
        const res = await params.execute();
        if (!res.ok) {
          setCardError({
            transferId: params.transferId,
            message: res.error.message,
          });
          return;
        }

        params.onSuccess?.();
        setLastActionResult({
          actionLabel: params.actionLabel,
          transferId: res.data.transferId,
          status: res.data.status,
          version: res.data.version,
          ledgerEntryCount: res.data.ledgerEntryIds?.length ?? null,
        });
        router.refresh();
      } catch (error) {
        setCardError({
          transferId: params.transferId,
          message:
            error instanceof Error
              ? error.message
              : "Unexpected error updating transfer.",
        });
      }
    });
  }

  function handleSubmitTransfer(transfer: TransferView) {
    runCardLifecycleAction({
      transferId: transfer.id,
      actionLabel: "Transfer Request Submitted",
      execute: () => submitTransferAction({ transferId: transfer.id }),
    });
  }

  function handleApproveTransfer(transfer: TransferView) {
    runCardLifecycleAction({
      transferId: transfer.id,
      actionLabel: "Transfer Approved",
      execute: () =>
        approveTransferAction({
          transferId: transfer.id,
          decision: true,
        }),
      onSuccess: () => {
        setDecisionReasonById((prev) => {
          if (!(transfer.id in prev)) return prev;
          const next = { ...prev };
          delete next[transfer.id];
          return next;
        });
      },
    });
  }

  function handleRejectTransfer(transfer: TransferView) {
    const reason = (decisionReasonById[transfer.id] ?? "").trim();
    if (!reason) {
      setCreateError(null);
      setCardError({
        transferId: transfer.id,
        message: "A rejection reason is required when declining a transfer.",
      });
      return;
    }

    runCardLifecycleAction({
      transferId: transfer.id,
      actionLabel: "Transfer Rejected",
      execute: () =>
        approveTransferAction({
          transferId: transfer.id,
          decision: false,
          reason,
        }),
      onSuccess: () => {
        setDecisionReasonById((prev) => {
          const next = { ...prev };
          delete next[transfer.id];
          return next;
        });
      },
    });
  }

  function handleCancelTransfer(transfer: TransferView) {
    const reason = (cancelReasonById[transfer.id] ?? "").trim();
    if (!reason) {
      setCreateError(null);
      setCardError({
        transferId: transfer.id,
        message: "Cancellation reason is required.",
      });
      return;
    }

    runCardLifecycleAction({
      transferId: transfer.id,
      actionLabel: "Transfer Cancelled",
      execute: () =>
        cancelTransferAction({
          transferId: transfer.id,
          reason,
        }),
      onSuccess: () => {
        setCancelReasonById((prev) => {
          const next = { ...prev };
          delete next[transfer.id];
          return next;
        });
      },
    });
  }

  function handleDispatchTransfer(transfer: TransferView) {
    const scopeKey = `${transfer.id}:v${transfer.version}:dispatch`;
    const idempotencyKey = getOrCreateAttemptKey(scopeKey);
    runCardLifecycleAction({
      transferId: transfer.id,
      actionLabel: "Transfer Dispatched",
      execute: () =>
        dispatchTransferAction({
          transferId: transfer.id,
          idempotencyKey,
        }),
      onSuccess: () => clearAttemptKey(scopeKey),
    });
  }

  function handleReceiveTransfer(transfer: TransferView) {
    const scopeKey = `${transfer.id}:v${transfer.version}:receive`;
    const idempotencyKey = getOrCreateAttemptKey(scopeKey);
    runCardLifecycleAction({
      transferId: transfer.id,
      actionLabel: "Transfer Receipt Confirmed",
      execute: () =>
        receiveTransferAction({
          transferId: transfer.id,
          idempotencyKey,
        }),
      onSuccess: () => clearAttemptKey(scopeKey),
    });
  }

  function goToPage(nextPage: number) {
    router.push(buildTransfersHref(statusFilter, nextPage));
  }

  return (
    <div className="min-w-0 space-y-6">
      {/* Header & Role Badges */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Inter-Branch Transfers
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Full-quantity inter-branch stock requests, four-eyes approvals, dispatch, and
            receipt.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge variant="outline">
            {activeBranchId === "all"
              ? `Viewing ${allOrgBranches.length} org branches`
              : (() => {
                  const active = branchMap.get(activeBranchId);
                  return active
                    ? `Scoped to ${active.code} · ${active.name}`
                    : "Scoped branch";
                })()}
          </Badge>
          <Badge variant="secondary">{ROLE_LABELS[role]}</Badge>
          {role === "read_only_analyst" ? (
            <Badge variant="outline">Read-Only</Badge>
          ) : null}
        </div>
      </div>

      {/* Transfer Policy Note */}
      <section
        aria-label="Inter-branch transfer policy"
        className="rounded-lg border border-amber-300 bg-amber-50/80 px-4 py-3 text-xs text-amber-950"
      >
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 size-4 shrink-0 text-amber-800" aria-hidden="true" />
          <p className="leading-relaxed font-medium">
            Full-quantity transfers only (no partial dispatch or partial receipt).
            Approval checks advisory availability without reserving stock (DEC-009).
            Dispatch deducts source <code className="font-mono">available_qty</code> into
            destination <code className="font-mono">in_transit_qty</code>, and Receipt
            converts destination <code className="font-mono">in_transit_qty</code> into{" "}
            <code className="font-mono">available_qty</code>.
          </p>
        </div>
      </section>

      {/* Confirmation Banner */}
      {lastActionResult ? (
        <Card
          role="status"
          data-testid="transfer-action-banner"
          className="min-w-0 border-emerald-500/40 bg-emerald-500/5"
        >
          <CardHeader className="pb-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                <CardTitle className="text-base">
                  {lastActionResult.actionLabel}
                </CardTitle>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setLastActionResult(null)}
              >
                Dismiss
              </Button>
            </div>
            <CardDescription className="font-mono text-xs break-all text-emerald-900 dark:text-emerald-200">
              Transfer {lastActionResult.transferId} · Status: {lastActionResult.status} ·
              v{lastActionResult.version}
              {lastActionResult.ledgerEntryCount && lastActionResult.ledgerEntryCount > 0
                ? ` · ${lastActionResult.ledgerEntryCount} stock ledger entries posted`
                : ""}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}

      {/* Status Filter Pills */}
      <nav aria-label="Filter transfers by status" className="flex flex-wrap gap-2">
        {STATUS_FILTER_OPTIONS.map((status) => {
          const isActive = statusFilter === status;
          const count = workspace.statusCounts[status] ?? 0;
          return (
            <Link
              key={status}
              href={`/transfers?status=${status}`}
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                isActive
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-foreground hover:bg-muted",
              )}
            >
              <span>{status}</span>
              <Badge
                variant={isActive ? "secondary" : "outline"}
                className="h-4 px-1.5 font-mono text-[11px] tabular-nums"
              >
                {count}
              </Badge>
            </Link>
          );
        })}
      </nav>

      {/* Create Transfer Card */}
      {canCreateTransfer ? (
        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ArrowLeftRight className="size-4 shrink-0" aria-hidden="true" />
              Create Inter-Branch Transfer
            </CardTitle>
            <CardDescription>
              Draft a full-quantity transfer between two active organization branches or
              create and submit it directly for source approval.
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0">
            {allOrgBranches.length < 2 || productOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                At least two active branches and one active catalog SKU are required to
                create an inter-branch transfer.
              </p>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleCreateTransfer(true);
                }}
                className="space-y-4"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="transfer-source-branch">Source branch</Label>
                    <select
                      id="transfer-source-branch"
                      aria-label="Source branch"
                      value={effectiveSourceBranchId}
                      onChange={(e) => {
                        setSourceBranchId(e.target.value);
                        setCreateError(null);
                      }}
                      className="flex h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {allOrgBranches.map((branch) => (
                        <option key={branch.id} value={branch.id}>
                          {branch.code} · {branch.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="min-w-0 space-y-1.5">
                    <Label htmlFor="transfer-destination-branch">
                      Destination branch
                    </Label>
                    <select
                      id="transfer-destination-branch"
                      aria-label="Destination branch"
                      value={effectiveDestBranchId}
                      onChange={(e) => {
                        setDestinationBranchId(e.target.value);
                        setCreateError(null);
                      }}
                      className="flex h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {allOrgBranches.map((branch) => (
                        <option key={branch.id} value={branch.id}>
                          {branch.code} · {branch.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {sameBranchSelected ? (
                  <p className="flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                    <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                    Source and destination branches must differ.
                  </p>
                ) : null}

                {!branchManagerHasEitherSide ? (
                  <p className="flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                    <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                    Branch managers must select an assigned branch as either the source or
                    destination branch.
                  </p>
                ) : null}

                {/* Line Items */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">
                      Transfer Line Items
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={handleAddLine}
                    >
                      <Plus className="mr-1 size-3.5" aria-hidden="true" />
                      Add SKU line
                    </Button>
                  </div>

                  <div className="space-y-3">
                    {resolvedLines.map((line, idx) => {
                      const skuLabel =
                        idx === 0 ? "Product SKU" : `Product SKU (Line ${idx + 1})`;
                      const qtyLabel =
                        idx === 0
                          ? "Transfer quantity"
                          : `Transfer quantity (Line ${idx + 1})`;
                      const sourceQtyMissingByScope =
                        !hasSourceAccessForDraft && line.rawAvailable === undefined;
                      const sourceAvailQty = line.rawAvailable ?? 0;
                      const exceedsAdvisoryStock =
                        !sourceQtyMissingByScope &&
                        line.parsedQty !== null &&
                        line.parsedQty > sourceAvailQty;

                      return (
                        <div
                          key={line.key}
                          className="min-w-0 rounded-lg border border-border bg-muted/20 p-3"
                        >
                          <div className="grid gap-3 md:grid-cols-12 md:items-end">
                            <div className="min-w-0 space-y-1.5 md:col-span-6">
                              <Label htmlFor={`transfer-line-sku-${line.key}`}>
                                {skuLabel}
                              </Label>
                              <select
                                id={`transfer-line-sku-${line.key}`}
                                aria-label={skuLabel}
                                value={line.effectiveProductId}
                                onChange={(e) =>
                                  handleUpdateLine(line.key, {
                                    productId: e.target.value,
                                  })
                                }
                                className="flex h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-xs focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
                              >
                                {productOptions.map((product) => {
                                  const avail =
                                    product.availableByBranchId[effectiveSourceBranchId];
                                  return (
                                    <option key={product.id} value={product.id}>
                                      {hasSourceAccessForDraft || avail !== undefined
                                        ? `${product.sku} · ${product.name} (${avail ?? 0} avail)`
                                        : `${product.sku} · ${product.name}`}
                                    </option>
                                  );
                                })}
                              </select>
                            </div>

                            <div className="min-w-0 space-y-1.5 md:col-span-3">
                              <Label htmlFor={`transfer-line-qty-${line.key}`}>
                                {qtyLabel}
                              </Label>
                              <Input
                                id={`transfer-line-qty-${line.key}`}
                                aria-label={qtyLabel}
                                required
                                type="number"
                                min={1}
                                max={1000000000}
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

                            <div className="flex items-center justify-end md:col-span-3">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={lines.length <= 1}
                                onClick={() => handleRemoveLine(line.key)}
                              >
                                <Trash2 className="mr-1 size-3.5" aria-hidden="true" />
                                Remove line
                              </Button>
                            </div>
                          </div>

                          <div className="mt-2 text-xs">
                            {sourceQtyMissingByScope ? (
                              <span className="text-muted-foreground">
                                Source balance hidden by branch scope
                              </span>
                            ) : (
                              <span
                                className={
                                  exceedsAdvisoryStock
                                    ? "text-amber-700 dark:text-amber-300"
                                    : "text-muted-foreground"
                                }
                              >
                                Source available: {sourceAvailQty} unit(s)
                                {exceedsAdvisoryStock
                                  ? " — exceeds current source stock (dispatch requires sufficient available stock)"
                                  : ""}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {createError ? (
                  <div
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    {createError}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isPending}
                    onClick={() => handleCreateTransfer(false)}
                  >
                    Save Draft
                  </Button>
                  <Button type="submit" disabled={isPending}>
                    Create &amp; Submit Request
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Transfers List */}
      <section aria-label="Transfers list" className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold tracking-tight text-foreground">
            Transfer Queue &amp; History
          </h2>
          <p className="text-xs text-muted-foreground tabular-nums">
            Showing {workspace.transfers.length} of {workspace.totalCount} transfer(s)
            {" · "}Page {workspace.page} of {workspace.totalPages}
          </p>
        </div>

        {workspace.transfers.length === 0 ? (
          <Card className="min-w-0">
            <CardContent className="py-8">
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                {statusFilter === "ALL"
                  ? "No inter-branch transfers recorded in this branch scope yet."
                  : `No transfers with status ${statusFilter} in this branch scope.`}
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-4">
            {workspace.transfers.map((transfer) => {
              const statusBadge = getStatusBadgeProps(transfer.status);
              const { permissions } = transfer;
              const decisionReason = decisionReasonById[transfer.id] ?? "";
              const cancelReason = cancelReasonById[transfer.id] ?? "";
              const thisCardError =
                cardError?.transferId === transfer.id ? cardError.message : null;

              return (
                <Card
                  key={transfer.id}
                  data-transfer-id={transfer.id}
                  className="min-w-0"
                >
                  <CardHeader className="pb-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <CardTitle className="text-base">
                            Transfer #{transfer.id.slice(0, 8)}
                          </CardTitle>
                          <span className="font-mono text-sm font-medium text-foreground">
                            {transfer.sourceBranchCode} -&gt;{" "}
                            {transfer.destinationBranchCode}
                          </span>
                          <Badge
                            variant={statusBadge.variant}
                            className={cn("font-mono", statusBadge.className)}
                          >
                            {transfer.status}
                          </Badge>
                          <Badge variant="outline" className="font-mono">
                            v{transfer.version}
                          </Badge>
                        </div>
                        <CardDescription className="space-y-0.5 text-xs">
                          <div className="break-words">
                            {transfer.sourceBranchName} -&gt;{" "}
                            {transfer.destinationBranchName} ·{" "}
                            <span className="font-mono tabular-nums">
                              {transfer.totalUnits} total unit(s)
                            </span>
                          </div>
                          <div className="font-mono break-all">ID: {transfer.id}</div>
                        </CardDescription>
                      </div>

                      <div className="font-mono text-xs text-muted-foreground">
                        <div>Created: {formatUtcTimestamp(transfer.createdAt)}</div>
                        <div>Updated: {formatUtcTimestamp(transfer.updatedAt)}</div>
                      </div>
                    </div>
                  </CardHeader>

                  <CardContent className="min-w-0 space-y-4">
                    {/* Actor Trail */}
                    <div className="grid gap-1.5 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs sm:grid-cols-2">
                      <div className="min-w-0 break-words">
                        <span className="text-muted-foreground">Created by: </span>
                        <span className="font-medium text-foreground">
                          {transfer.createdByLabel}
                          {transfer.createdBy === userId ? " (You)" : ""}
                        </span>
                      </div>

                      {transfer.approvedByLabel ? (
                        <div className="min-w-0 break-words">
                          <span className="text-muted-foreground">Approved by: </span>
                          <span className="font-medium text-foreground">
                            {transfer.approvedByLabel}
                          </span>
                          {transfer.approvedAt ? (
                            <span className="font-mono text-muted-foreground">
                              {" "}
                              ({formatUtcTimestamp(transfer.approvedAt)})
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {transfer.dispatchedByLabel ? (
                        <div className="min-w-0 break-words">
                          <span className="text-muted-foreground">Dispatched by: </span>
                          <span className="font-medium text-foreground">
                            {transfer.dispatchedByLabel}
                          </span>
                          {transfer.dispatchedAt ? (
                            <span className="font-mono text-muted-foreground">
                              {" "}
                              ({formatUtcTimestamp(transfer.dispatchedAt)})
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {transfer.receivedByLabel ? (
                        <div className="min-w-0 break-words">
                          <span className="text-muted-foreground">Received by: </span>
                          <span className="font-medium text-foreground">
                            {transfer.receivedByLabel}
                          </span>
                          {transfer.receivedAt ? (
                            <span className="font-mono text-muted-foreground">
                              {" "}
                              ({formatUtcTimestamp(transfer.receivedAt)})
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {transfer.rejectedByLabel ? (
                        <div className="min-w-0 break-words">
                          <span className="text-muted-foreground">Rejected by: </span>
                          <span className="font-medium text-foreground">
                            {transfer.rejectedByLabel}
                          </span>
                          {transfer.rejectedAt ? (
                            <span className="font-mono text-muted-foreground">
                              {" "}
                              ({formatUtcTimestamp(transfer.rejectedAt)})
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {transfer.cancelledByLabel ? (
                        <div className="min-w-0 break-words">
                          <span className="text-muted-foreground">Cancelled by: </span>
                          <span className="font-medium text-foreground">
                            {transfer.cancelledByLabel}
                          </span>
                          {transfer.cancelledAt ? (
                            <span className="font-mono text-muted-foreground">
                              {" "}
                              ({formatUtcTimestamp(transfer.cancelledAt)})
                            </span>
                          ) : null}
                        </div>
                      ) : null}

                      {transfer.rejectionReason ? (
                        <div className="min-w-0 break-words sm:col-span-2">
                          <span className="text-muted-foreground">
                            Rejection reason:{" "}
                          </span>
                          <span className="font-medium text-destructive">
                            {transfer.rejectionReason}
                          </span>
                        </div>
                      ) : null}

                      {transfer.cancellationReason ? (
                        <div className="min-w-0 break-words sm:col-span-2">
                          <span className="text-muted-foreground">
                            Cancellation reason:{" "}
                          </span>
                          <span className="font-medium text-destructive">
                            {transfer.cancellationReason}
                          </span>
                        </div>
                      ) : null}

                      {transfer.sourceProposalId ? (
                        <div className="min-w-0 font-mono break-all text-muted-foreground sm:col-span-2">
                          Source Proposal: {transfer.sourceProposalId}
                        </div>
                      ) : null}
                    </div>

                    {/* Line Items Table */}
                    <div className="min-w-0 overflow-x-auto">
                      <table className="w-full min-w-[440px] border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-border text-left text-xs tracking-wide text-muted-foreground uppercase">
                            <th className="py-2 pr-4 font-medium">SKU</th>
                            <th className="py-2 pr-4 font-medium">Product</th>
                            <th className="py-2 pr-4 text-right font-medium">Quantity</th>
                            <th className="py-2 text-right font-medium">
                              Source Available
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border/70">
                          {transfer.items.map((item) => (
                            <tr key={item.id}>
                              <td className="py-2 pr-4 font-mono text-xs font-medium text-foreground">
                                {item.sku}
                              </td>
                              <td className="py-2 pr-4 text-xs text-foreground">
                                {item.productName}
                              </td>
                              <td className="py-2 pr-4 text-right font-mono text-xs font-medium tabular-nums">
                                {item.quantity}
                              </td>
                              <td className="py-2 text-right font-mono text-xs text-muted-foreground tabular-nums">
                                {item.sourceAvailableQty === null
                                  ? "Hidden by branch scope"
                                  : item.sourceAvailableQty}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Four-eyes Self-Approval Notice */}
                    {permissions.approveBlockedBySelfApproval ? (
                      <div className="flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                        <ShieldAlert className="size-4 shrink-0" aria-hidden="true" />
                        <span>
                          Four-eyes rule: creator/editor cannot approve own transfer
                        </span>
                      </div>
                    ) : null}

                    {/* Card Action Error */}
                    {thisCardError ? (
                      <div
                        role="alert"
                        className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                      >
                        {thisCardError}
                      </div>
                    ) : null}

                    {/* Lifecycle Action Controls */}
                    {permissions.canSubmit ||
                    permissions.canApprove ||
                    permissions.canReject ||
                    permissions.canCancel ||
                    permissions.canDispatch ||
                    permissions.canReceive ? (
                      <div className="space-y-3 border-t border-border pt-3">
                        <div className="flex flex-wrap items-center gap-2">
                          {permissions.canSubmit ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleSubmitTransfer(transfer)}
                            >
                              Submit Request
                            </Button>
                          ) : null}

                          {permissions.canApprove ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleApproveTransfer(transfer)}
                            >
                              Approve Transfer
                            </Button>
                          ) : null}

                          {permissions.canDispatch ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleDispatchTransfer(transfer)}
                            >
                              <Truck className="mr-1 size-3.5" aria-hidden="true" />
                              Dispatch Transfer
                            </Button>
                          ) : null}

                          {permissions.canReceive ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={isPending}
                              onClick={() => handleReceiveTransfer(transfer)}
                            >
                              <PackageCheck
                                className="mr-1 size-3.5"
                                aria-hidden="true"
                              />
                              Confirm Receipt
                            </Button>
                          ) : null}
                        </div>

                        {permissions.canApprove || permissions.canReject ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              aria-label={`Decision reason for ${transfer.id}`}
                              maxLength={1000}
                              placeholder="Rejection reason (required to reject)"
                              className="min-w-0 flex-1 sm:max-w-sm"
                              value={decisionReason}
                              onChange={(e) => {
                                const val = e.target.value;
                                setDecisionReasonById((prev) => ({
                                  ...prev,
                                  [transfer.id]: val,
                                }));
                                if (cardError?.transferId === transfer.id) {
                                  setCardError(null);
                                }
                              }}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={isPending}
                              onClick={() => handleRejectTransfer(transfer)}
                            >
                              Reject Transfer
                            </Button>
                          </div>
                        ) : null}

                        {permissions.canCancel ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <Input
                              aria-label={`Reason for ${transfer.id}`}
                              maxLength={1000}
                              placeholder="Cancellation reason (required to cancel)"
                              className="min-w-0 flex-1 sm:max-w-sm"
                              value={cancelReason}
                              onChange={(e) => {
                                const val = e.target.value;
                                setCancelReasonById((prev) => ({
                                  ...prev,
                                  [transfer.id]: val,
                                }));
                                if (cardError?.transferId === transfer.id) {
                                  setCardError(null);
                                }
                              }}
                            />
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isPending}
                              onClick={() => handleCancelTransfer(transfer)}
                            >
                              Cancel Transfer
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

        {/* Pagination */}
        {workspace.totalPages > 1 ? (
          <div className="flex items-center justify-between border-t border-border pt-4">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={workspace.page <= 1}
              onClick={() => goToPage(workspace.page - 1)}
            >
              Previous
            </Button>
            <span className="text-xs text-muted-foreground tabular-nums">
              Page {workspace.page} of {workspace.totalPages}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={workspace.page >= workspace.totalPages}
              onClick={() => goToPage(workspace.page + 1)}
            >
              Next
            </Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
