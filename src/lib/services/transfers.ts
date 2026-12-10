import type { SupabaseClient } from "@supabase/supabase-js";
import { hasAuthorizedBranch } from "@/lib/auth/permissions";
import type {
  AuthorizedContext,
  BranchSummary,
  Database,
  TransferStatus,
  UserRole,
} from "@/types/database";

export interface TransferLineItemView {
  id: string;
  productId: string;
  sku: string;
  productName: string;
  quantity: number;
  sourceAvailableQty: number | null;
}

export interface TransferActionPermissions {
  canSubmit: boolean;
  canApprove: boolean;
  canReject: boolean;
  approveBlockedBySelfApproval: boolean;
  canCancel: boolean;
  canDispatch: boolean;
  canReceive: boolean;
}

export interface TransferView {
  id: string;
  sourceBranchId: string;
  sourceBranchCode: string;
  sourceBranchName: string;
  destinationBranchId: string;
  destinationBranchCode: string;
  destinationBranchName: string;
  status: TransferStatus;
  sourceProposalId: string | null;
  createdBy: string;
  createdByLabel: string;
  lastEditedBy: string | null;
  approvedBy: string | null;
  approvedByLabel: string | null;
  approvedAt: string | null;
  dispatchedBy: string | null;
  dispatchedByLabel: string | null;
  dispatchedAt: string | null;
  receivedBy: string | null;
  receivedByLabel: string | null;
  receivedAt: string | null;
  rejectedBy: string | null;
  rejectedByLabel: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  cancelledBy: string | null;
  cancelledByLabel: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  totalUnits: number;
  items: TransferLineItemView[];
  permissions: TransferActionPermissions;
}

export interface TransferProductOption {
  id: string;
  sku: string;
  name: string;
  category: string | null;
  availableByBranchId: Record<string, number>;
  inTransitByBranchId: Record<string, number>;
}

export interface TransfersWorkspaceData {
  allOrgBranches: BranchSummary[];
  productOptions: TransferProductOption[];
  transfers: TransferView[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
  statusCounts: Record<TransferStatus | "ALL", number>;
}

export type TransferDraftLineInput = {
  productId: string;
  quantity: number;
};

/**
 * Merges duplicate product lines and validates a transfer draft before RPC execution.
 */
export function normalizeTransferDraftLines(
  lines: ReadonlyArray<TransferDraftLineInput>,
): { ok: true; items: TransferDraftLineInput[] } | { ok: false; message: string } {
  if (lines.length === 0 || lines.length > 200) {
    return {
      ok: false,
      message: "Between 1 and 200 transfer line items are required.",
    };
  }

  const totals = new Map<string, number>();
  for (const line of lines) {
    if (!line.productId) {
      return { ok: false, message: "Each line requires a valid SKU selection." };
    }
    if (
      !Number.isInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > 1_000_000_000
    ) {
      return {
        ok: false,
        message: "Transfer quantity must be a whole integer between 1 and 1,000,000,000.",
      };
    }
    const merged = (totals.get(line.productId) ?? 0) + line.quantity;
    if (merged > 1_000_000_000) {
      return {
        ok: false,
        message: "Combined SKU quantity cannot exceed 1,000,000,000 units.",
      };
    }
    totals.set(line.productId, merged);
  }

  const items = [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([productId, quantity]) => ({ productId, quantity }));

  return { ok: true, items };
}

/**
 * Pure helper evaluating which transfer lifecycle transitions the signed-in user
 * is eligible to invoke, mirroring DB RPC authorization and four-eyes rules.
 */
export function evaluateTransferPermissions(params: {
  role: UserRole;
  userId: string;
  assignedBranchIds: ReadonlyArray<string>;
  status: TransferStatus;
  sourceBranchId: string;
  destinationBranchId: string;
  createdBy: string;
  lastEditedBy: string | null;
}): TransferActionPermissions {
  const {
    role,
    userId,
    assignedBranchIds,
    status,
    sourceBranchId,
    destinationBranchId,
    createdBy,
    lastEditedBy,
  } = params;

  const hasSourceAccess =
    role === "org_admin" ||
    (role === "branch_manager" && assignedBranchIds.includes(sourceBranchId));
  const hasDestAccess =
    role === "org_admin" ||
    (role === "branch_manager" && assignedBranchIds.includes(destinationBranchId));

  const canCreateSide =
    role === "org_admin" ||
    role === "procurement_manager" ||
    (role === "branch_manager" &&
      (assignedBranchIds.includes(sourceBranchId) ||
        assignedBranchIds.includes(destinationBranchId)));

  const canSubmit = status === "DRAFT" && canCreateSide;

  const isFourEyesBlocked = createdBy === userId || lastEditedBy === userId;
  const canApproverRole =
    status === "REQUESTED" &&
    (role === "org_admin" || (role === "branch_manager" && hasSourceAccess));

  const canApprove = canApproverRole && !isFourEyesBlocked;
  const canReject = canApprove;
  const approveBlockedBySelfApproval = canApproverRole && isFourEyesBlocked;

  const canCancel =
    (status === "DRAFT" || status === "REQUESTED" || status === "APPROVED") &&
    (role === "org_admin" ||
      (role === "procurement_manager" &&
        createdBy === userId &&
        (status === "DRAFT" || status === "REQUESTED")) ||
      (role === "branch_manager" &&
        (assignedBranchIds.includes(sourceBranchId) ||
          (assignedBranchIds.includes(destinationBranchId) && createdBy === userId))));

  const canDispatch = status === "APPROVED" && hasSourceAccess;
  const canReceive = status === "DISPATCHED" && hasDestAccess;

  return {
    canSubmit,
    canApprove,
    canReject,
    approveBlockedBySelfApproval,
    canCancel,
    canDispatch,
    canReceive,
  };
}

function actorDisplay(
  userId: string | null,
  actorMap: Map<string, { fullName: string; email: string }>,
): string | null {
  if (!userId) return null;
  const actor = actorMap.get(userId);
  return actor ? `${actor.fullName} (${actor.email})` : userId.slice(0, 8);
}

/**
 * Loads all active org branches (for sibling counterparty selection per RLS),
 * active SKU stock visibility, and paginated scoped transfer documents.
 */
export async function listTransfersWorkspace(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  options?: {
    statusFilter?: TransferStatus | "ALL";
    page?: number;
    pageSize?: number;
  },
): Promise<TransfersWorkspaceData> {
  const page = Math.max(1, options?.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, options?.pageSize ?? 15));
  const statusFilter = options?.statusFilter ?? "ALL";

  const [branchesRes, productsRes, stockRes, statusRowsRes] = await Promise.all([
    supabase
      .from("branches")
      .select("id, organization_id, code, name, is_active")
      .eq("organization_id", ctx.organization.id)
      .eq("is_active", true)
      .order("code", { ascending: true }),
    supabase
      .from("products")
      .select("id, sku, name, category")
      .eq("organization_id", ctx.organization.id)
      .eq("is_active", true)
      .order("sku", { ascending: true }),
    supabase
      .from("branch_stock")
      .select("branch_id, product_id, available_qty, in_transit_qty")
      .eq("organization_id", ctx.organization.id),
    (() => {
      let q = supabase
        .from("transfers")
        .select("id, status, source_branch_id, destination_branch_id")
        .eq("organization_id", ctx.organization.id);
      if (ctx.activeBranchId !== "all" && hasAuthorizedBranch(ctx, ctx.activeBranchId)) {
        q = q.or(
          `source_branch_id.eq.${ctx.activeBranchId},destination_branch_id.eq.${ctx.activeBranchId}`,
        );
      }
      return q;
    })(),
  ]);

  if (branchesRes.error) {
    throw new Error(`Failed loading organization branches: ${branchesRes.error.message}`);
  }
  if (productsRes.error) {
    throw new Error(`Failed loading active SKUs: ${productsRes.error.message}`);
  }
  if (stockRes.error) {
    throw new Error(`Failed loading branch stock balances: ${stockRes.error.message}`);
  }
  if (statusRowsRes.error) {
    throw new Error(
      `Failed loading transfer status summary: ${statusRowsRes.error.message}`,
    );
  }

  // Also fetch inactive branch metadata if referenced by historical transfers
  const { data: allBranchesMeta, error: allBranchesErr } = await supabase
    .from("branches")
    .select("id, organization_id, code, name, is_active")
    .eq("organization_id", ctx.organization.id)
    .order("code", { ascending: true });
  if (allBranchesErr) {
    throw new Error(`Failed loading branch metadata: ${allBranchesErr.message}`);
  }

  const branchMetaMap = new Map<string, BranchSummary>();
  for (const b of allBranchesMeta ?? []) {
    branchMetaMap.set(b.id, {
      id: b.id,
      organizationId: b.organization_id,
      code: b.code,
      name: b.name,
      isActive: b.is_active,
    });
  }

  const allOrgBranches: BranchSummary[] = (branchesRes.data ?? []).map((b) => ({
    id: b.id,
    organizationId: b.organization_id,
    code: b.code,
    name: b.name,
    isActive: b.is_active,
  }));

  const stockLookup = new Map<string, { available: number; inTransit: number }>();
  const availableByProduct = new Map<string, Record<string, number>>();
  const inTransitByProduct = new Map<string, Record<string, number>>();

  for (const row of stockRes.data ?? []) {
    stockLookup.set(`${row.branch_id}:${row.product_id}`, {
      available: row.available_qty,
      inTransit: row.in_transit_qty,
    });
    const availMap = availableByProduct.get(row.product_id) ?? {};
    availMap[row.branch_id] = row.available_qty;
    availableByProduct.set(row.product_id, availMap);

    const transitMap = inTransitByProduct.get(row.product_id) ?? {};
    transitMap[row.branch_id] = row.in_transit_qty;
    inTransitByProduct.set(row.product_id, transitMap);
  }

  const productOptions: TransferProductOption[] = (productsRes.data ?? []).map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    category: p.category,
    availableByBranchId: availableByProduct.get(p.id) ?? {},
    inTransitByBranchId: inTransitByProduct.get(p.id) ?? {},
  }));

  const statusCounts: Record<TransferStatus | "ALL", number> = {
    ALL: 0,
    DRAFT: 0,
    REQUESTED: 0,
    APPROVED: 0,
    DISPATCHED: 0,
    RECEIVED: 0,
    REJECTED: 0,
    CANCELLED: 0,
  };
  for (const row of statusRowsRes.data ?? []) {
    statusCounts.ALL += 1;
    statusCounts[row.status] += 1;
  }

  const offset = (page - 1) * pageSize;
  let pageQuery = supabase
    .from("transfers")
    .select("*", { count: "exact" })
    .eq("organization_id", ctx.organization.id)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false });

  if (ctx.activeBranchId !== "all" && hasAuthorizedBranch(ctx, ctx.activeBranchId)) {
    pageQuery = pageQuery.or(
      `source_branch_id.eq.${ctx.activeBranchId},destination_branch_id.eq.${ctx.activeBranchId}`,
    );
  }
  if (statusFilter !== "ALL") {
    pageQuery = pageQuery.eq("status", statusFilter);
  }

  const {
    data: transferRows,
    count: totalCountRaw,
    error: transfersErr,
  } = await pageQuery.range(offset, offset + pageSize - 1);
  if (transfersErr) {
    throw new Error(`Failed loading transfers: ${transfersErr.message}`);
  }

  const rows = transferRows ?? [];
  const totalCount = totalCountRaw ?? rows.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  if (rows.length === 0) {
    return {
      allOrgBranches,
      productOptions,
      transfers: [],
      totalCount,
      page,
      pageSize,
      totalPages,
      statusCounts,
    };
  }

  const transferIds = rows.map((r) => r.id);
  const { data: itemsData, error: itemsErr } = await supabase
    .from("transfer_items")
    .select("id, transfer_id, product_id, quantity")
    .eq("organization_id", ctx.organization.id)
    .in("transfer_id", transferIds)
    .order("product_id", { ascending: true });
  if (itemsErr) {
    throw new Error(`Failed loading transfer line items: ${itemsErr.message}`);
  }

  const productIds = [...new Set((itemsData ?? []).map((i) => i.product_id))];
  const productMetaMap = new Map<string, { sku: string; name: string }>();
  if (productIds.length > 0) {
    const { data: prodMetaRows, error: prodMetaErr } = await supabase
      .from("products")
      .select("id, sku, name")
      .eq("organization_id", ctx.organization.id)
      .in("id", productIds);
    if (prodMetaErr) {
      throw new Error(`Failed loading transfer product metadata: ${prodMetaErr.message}`);
    }
    for (const pm of prodMetaRows ?? []) {
      productMetaMap.set(pm.id, { sku: pm.sku, name: pm.name });
    }
  }

  const actorIds = [
    ...new Set(
      rows
        .flatMap((r) => [
          r.created_by,
          r.approved_by,
          r.dispatched_by,
          r.received_by,
          r.rejected_by,
          r.cancelled_by,
        ])
        .filter((v): v is string => Boolean(v)),
    ),
  ];

  const actorMap = new Map<string, { fullName: string; email: string }>();
  if (actorIds.length > 0) {
    const { data: profiles, error: profErr } = await supabase
      .from("user_profiles")
      .select("id, full_name, email")
      .in("id", actorIds);
    if (profErr) {
      throw new Error(`Failed loading transfer actor profiles: ${profErr.message}`);
    }
    for (const p of profiles ?? []) {
      actorMap.set(p.id, { fullName: p.full_name, email: p.email });
    }
  }

  const itemsByTransferId = new Map<string, typeof itemsData>();
  for (const item of itemsData ?? []) {
    const list = itemsByTransferId.get(item.transfer_id) ?? [];
    list.push(item);
    itemsByTransferId.set(item.transfer_id, list);
  }

  const transfers: TransferView[] = rows.map((row) => {
    const srcBranch = branchMetaMap.get(row.source_branch_id);
    const dstBranch = branchMetaMap.get(row.destination_branch_id);
    const canSeeSourceStock =
      ctx.role !== "branch_manager" ||
      ctx.assignedBranchIds.includes(row.source_branch_id);

    const rawItems = itemsByTransferId.get(row.id) ?? [];
    const items: TransferLineItemView[] = rawItems.map((it) => {
      const prod = productMetaMap.get(it.product_id);
      const stockEntry = stockLookup.get(`${row.source_branch_id}:${it.product_id}`);
      return {
        id: it.id,
        productId: it.product_id,
        sku: prod?.sku ?? "UNKNOWN",
        productName: prod?.name ?? "Archived or unknown SKU",
        quantity: it.quantity,
        sourceAvailableQty: canSeeSourceStock ? (stockEntry?.available ?? 0) : null,
      };
    });

    const totalUnits = items.reduce((acc, item) => acc + item.quantity, 0);

    return {
      id: row.id,
      sourceBranchId: row.source_branch_id,
      sourceBranchCode: srcBranch?.code ?? "?",
      sourceBranchName: srcBranch?.name ?? "Unknown branch",
      destinationBranchId: row.destination_branch_id,
      destinationBranchCode: dstBranch?.code ?? "?",
      destinationBranchName: dstBranch?.name ?? "Unknown branch",
      status: row.status,
      sourceProposalId: row.source_proposal_id,
      createdBy: row.created_by,
      createdByLabel:
        actorDisplay(row.created_by, actorMap) ?? row.created_by.slice(0, 8),
      lastEditedBy: row.last_edited_by,
      approvedBy: row.approved_by,
      approvedByLabel: actorDisplay(row.approved_by, actorMap),
      approvedAt: row.approved_at,
      dispatchedBy: row.dispatched_by,
      dispatchedByLabel: actorDisplay(row.dispatched_by, actorMap),
      dispatchedAt: row.dispatched_at,
      receivedBy: row.received_by,
      receivedByLabel: actorDisplay(row.received_by, actorMap),
      receivedAt: row.received_at,
      rejectedBy: row.rejected_by,
      rejectedByLabel: actorDisplay(row.rejected_by, actorMap),
      rejectedAt: row.rejected_at,
      rejectionReason: row.rejection_reason,
      cancelledBy: row.cancelled_by,
      cancelledByLabel: actorDisplay(row.cancelled_by, actorMap),
      cancelledAt: row.cancelled_at,
      cancellationReason: row.cancellation_reason,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      totalUnits,
      items,
      permissions: evaluateTransferPermissions({
        role: ctx.role,
        userId: ctx.user.id,
        assignedBranchIds: ctx.assignedBranchIds,
        status: row.status,
        sourceBranchId: row.source_branch_id,
        destinationBranchId: row.destination_branch_id,
        createdBy: row.created_by,
        lastEditedBy: row.last_edited_by,
      }),
    };
  });

  return {
    allOrgBranches,
    productOptions,
    transfers,
    totalCount,
    page,
    pageSize,
    totalPages,
    statusCounts,
  };
}
