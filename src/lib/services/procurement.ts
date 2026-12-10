import type { SupabaseClient } from "@supabase/supabase-js";
import { hasAuthorizedBranch } from "@/lib/auth/permissions";
import type {
  AuthorizedContext,
  BranchSummary,
  Database,
  PurchaseOrderStatus,
  UserRole,
} from "@/types/database";

export interface SupplierView {
  id: string;
  code: string;
  name: string;
  leadTimeDays: number;
  contactNotes: string | null;
  isInternalSimulated: boolean;
  isActive: boolean;
}

export interface SupplierProductView {
  id: string;
  supplierId: string;
  productId: string;
  defaultUnitCostMinor: number;
  isPreferred: boolean;
  isActive: boolean;
}

export interface ProductOptionView {
  id: string;
  sku: string;
  name: string;
  category: string | null;
}

export interface PurchaseOrderItemView {
  id: string;
  productId: string;
  sku: string;
  productName: string;
  orderedQty: number;
  receivedQty: number;
  unitCostMinor: number;
  lineTotalMinor: number;
}

export interface PurchaseOrderPermissions {
  canSubmit: boolean;
  canApprove: boolean;
  canReject: boolean;
  approveBlockedBySelfApproval: boolean;
  canCancel: boolean;
  canReceive: boolean;
}

export interface PurchaseOrderView {
  id: string;
  status: PurchaseOrderStatus;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  destinationBranchId: string;
  destinationBranchCode: string;
  destinationBranchName: string;
  totalMinor: number;
  currencyCode: string;
  currencyMinorUnits: number;
  isInternalOnly: boolean;
  sourceProposalId: string | null;
  createdBy: string;
  createdByLabel: string;
  lastEditedBy: string | null;
  approvedBy: string | null;
  approvedByLabel: string | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejectedByLabel: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  cancelledBy: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  items: PurchaseOrderItemView[];
  receiptCount: number;
  permissions: PurchaseOrderPermissions;
}

export interface ProcurementWorkspaceData {
  branches: BranchSummary[];
  suppliers: SupplierView[];
  supplierProducts: SupplierProductView[];
  productOptions: ProductOptionView[];
  purchaseOrders: PurchaseOrderView[];
  statusCounts: Record<PurchaseOrderStatus | "ALL", number>;
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type PurchaseOrderLineInput = {
  productId: string;
  quantity: number;
  unitCostMinor: number;
};

/**
 * Merges duplicate product lines and validates one internal purchase order draft.
 */
export function normalizePurchaseOrderLines(
  lines: ReadonlyArray<PurchaseOrderLineInput>,
): { ok: true; items: PurchaseOrderLineInput[] } | { ok: false; message: string } {
  if (lines.length === 0 || lines.length > 200) {
    return { ok: false, message: "Between 1 and 200 purchase order lines are required." };
  }

  const totals = new Map<string, PurchaseOrderLineInput>();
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
        message: "Ordered quantity must be a whole integer between 1 and 1,000,000,000.",
      };
    }
    if (
      !Number.isInteger(line.unitCostMinor) ||
      line.unitCostMinor < 0 ||
      line.unitCostMinor > 9_007_199_254_740_991
    ) {
      return {
        ok: false,
        message: "Unit cost must be a non-negative whole minor amount.",
      };
    }
    const merged = totals.get(line.productId);
    if (merged) {
      const combinedQty = merged.quantity + line.quantity;
      if (combinedQty > 1_000_000_000) {
        return { ok: false, message: "Combined SKU quantity exceeds safe bounds." };
      }
      merged.quantity = combinedQty;
      if (merged.unitCostMinor !== line.unitCostMinor) {
        return {
          ok: false,
          message: "Duplicate SKU lines must use the same unit cost.",
        };
      }
    } else {
      totals.set(line.productId, { ...line });
    }
  }

  const items = [...totals.values()].sort((a, b) =>
    a.productId.localeCompare(b.productId),
  );
  return { ok: true, items };
}

/**
 * Pure mirror of the DB four-eyes and branch-scope rules for purchase orders.
 */
export function evaluatePurchaseOrderPermissions(params: {
  role: UserRole;
  userId: string;
  assignedBranchIds: ReadonlyArray<string>;
  status: PurchaseOrderStatus;
  destinationBranchId: string;
  createdBy: string;
  lastEditedBy: string | null;
  approvedBy: string | null;
}): PurchaseOrderPermissions {
  const {
    role,
    userId,
    assignedBranchIds,
    status,
    destinationBranchId,
    createdBy,
    lastEditedBy,
    approvedBy,
  } = params;

  const canCreateSide =
    role === "org_admin" ||
    role === "procurement_manager" ||
    (role === "branch_manager" && assignedBranchIds.includes(destinationBranchId));

  const isFourEyesBlocked = createdBy === userId || lastEditedBy === userId;
  const canApproverRole =
    status === "PENDING_APPROVAL" &&
    (role === "org_admin" ||
      (role === "branch_manager" && assignedBranchIds.includes(destinationBranchId)));

  const canApprove = canApproverRole && !isFourEyesBlocked && approvedBy !== userId;
  const canReject = canApprove;

  const canCancel =
    (status === "DRAFT" || status === "PENDING_APPROVAL" || status === "APPROVED") &&
    (role === "org_admin" ||
      (role === "procurement_manager" && createdBy === userId) ||
      (role === "branch_manager" && assignedBranchIds.includes(destinationBranchId)));

  const canReceive =
    status === "APPROVED" || status === "PARTIALLY_RECEIVED"
      ? role === "org_admin" ||
        role === "procurement_manager" ||
        (role === "branch_manager" && assignedBranchIds.includes(destinationBranchId))
      : false;

  return {
    canSubmit: status === "DRAFT" && canCreateSide,
    canApprove,
    canReject,
    approveBlockedBySelfApproval: canApproverRole && isFourEyesBlocked,
    canCancel,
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
 * Loads the internal supplier directory, SKU cost mappings, scoped purchase
 * orders with their lines, and receipt counts for the current branch scope.
 */
export async function listProcurementWorkspace(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  options?: {
    statusFilter?: PurchaseOrderStatus | "ALL";
    page?: number;
    pageSize?: number;
  },
): Promise<ProcurementWorkspaceData> {
  const page = Math.max(1, options?.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, options?.pageSize ?? 12));
  const statusFilter = options?.statusFilter ?? "ALL";

  const [
    branchesRes,
    suppliersRes,
    supplierProductsRes,
    productsRes,
    statusRowsRes,
    receiptsRes,
  ] = await Promise.all([
    supabase
      .from("branches")
      .select("id, organization_id, code, name, is_active")
      .eq("organization_id", ctx.organization.id)
      .order("code", { ascending: true }),
    supabase
      .from("suppliers")
      .select("*")
      .eq("organization_id", ctx.organization.id)
      .order("code", { ascending: true }),
    supabase
      .from("supplier_products")
      .select("*")
      .eq("organization_id", ctx.organization.id)
      .order("product_id", { ascending: true }),
    supabase
      .from("products")
      .select("id, sku, name, category")
      .eq("organization_id", ctx.organization.id)
      .eq("is_active", true)
      .order("sku", { ascending: true }),
    (() => {
      let q = supabase
        .from("purchase_orders")
        .select("id, status, destination_branch_id")
        .eq("organization_id", ctx.organization.id);
      if (ctx.activeBranchId !== "all" && hasAuthorizedBranch(ctx, ctx.activeBranchId)) {
        q = q.eq("destination_branch_id", ctx.activeBranchId);
      }
      return q;
    })(),
    supabase
      .from("goods_receipts")
      .select("id, purchase_order_id")
      .eq("organization_id", ctx.organization.id),
  ]);

  if (branchesRes.error)
    throw new Error(`Failed loading branches: ${branchesRes.error.message}`);
  if (suppliersRes.error)
    throw new Error(`Failed loading suppliers: ${suppliersRes.error.message}`);
  if (supplierProductsRes.error) {
    throw new Error(
      `Failed loading supplier SKU costs: ${supplierProductsRes.error.message}`,
    );
  }
  if (productsRes.error)
    throw new Error(`Failed loading active SKUs: ${productsRes.error.message}`);
  if (statusRowsRes.error) {
    throw new Error(
      `Failed loading purchase order summary: ${statusRowsRes.error.message}`,
    );
  }
  if (receiptsRes.error) {
    throw new Error(`Failed loading goods receipts: ${receiptsRes.error.message}`);
  }

  const branches: BranchSummary[] = (branchesRes.data ?? []).map((b) => ({
    id: b.id,
    organizationId: b.organization_id,
    code: b.code,
    name: b.name,
    isActive: b.is_active,
  }));
  const branchMap = new Map(branches.map((b) => [b.id, b]));

  const suppliers: SupplierView[] = (suppliersRes.data ?? []).map((s) => ({
    id: s.id,
    code: s.code,
    name: s.name,
    leadTimeDays: s.lead_time_days,
    contactNotes: s.contact_notes,
    isInternalSimulated: s.is_internal_simulated,
    isActive: s.is_active,
  }));
  const supplierMap = new Map(suppliers.map((s) => [s.id, s]));

  const supplierProducts: SupplierProductView[] = (supplierProductsRes.data ?? []).map(
    (sp) => ({
      id: sp.id,
      supplierId: sp.supplier_id,
      productId: sp.product_id,
      defaultUnitCostMinor: sp.default_unit_cost_minor,
      isPreferred: sp.is_preferred,
      isActive: sp.is_active,
    }),
  );
  const costLookup = new Map<string, SupplierProductView>();
  for (const sp of supplierProducts) {
    costLookup.set(`${sp.supplierId}:${sp.productId}`, sp);
  }

  const productOptions: ProductOptionView[] = (productsRes.data ?? []).map((p) => ({
    id: p.id,
    sku: p.sku,
    name: p.name,
    category: p.category,
  }));
  const productMap = new Map(productOptions.map((p) => [p.id, p]));

  const statusCounts: Record<PurchaseOrderStatus | "ALL", number> = {
    ALL: 0,
    DRAFT: 0,
    PENDING_APPROVAL: 0,
    APPROVED: 0,
    PARTIALLY_RECEIVED: 0,
    RECEIVED: 0,
    REJECTED: 0,
    CANCELLED: 0,
  };
  for (const row of statusRowsRes.data ?? []) {
    statusCounts.ALL += 1;
    statusCounts[row.status] += 1;
  }

  const receiptCounts = new Map<string, number>();
  for (const receipt of receiptsRes.data ?? []) {
    receiptCounts.set(
      receipt.purchase_order_id,
      (receiptCounts.get(receipt.purchase_order_id) ?? 0) + 1,
    );
  }

  const offset = (page - 1) * pageSize;
  let pageQuery = supabase
    .from("purchase_orders")
    .select("*", { count: "exact" })
    .eq("organization_id", ctx.organization.id)
    .order("updated_at", { ascending: false })
    .order("id", { ascending: false });
  if (ctx.activeBranchId !== "all" && hasAuthorizedBranch(ctx, ctx.activeBranchId)) {
    pageQuery = pageQuery.eq("destination_branch_id", ctx.activeBranchId);
  }
  if (statusFilter !== "ALL") {
    pageQuery = pageQuery.eq("status", statusFilter);
  }

  const {
    data: poRows,
    count: totalCountRaw,
    error: poErr,
  } = await pageQuery.range(offset, offset + pageSize - 1);
  if (poErr) throw new Error(`Failed loading purchase orders: ${poErr.message}`);

  const rows = poRows ?? [];
  const totalCount = totalCountRaw ?? rows.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  if (rows.length === 0) {
    return {
      branches,
      suppliers,
      supplierProducts,
      productOptions,
      purchaseOrders: [],
      statusCounts,
      totalCount,
      page,
      pageSize,
      totalPages,
    };
  }

  const { data: itemRows, error: itemsErr } = await supabase
    .from("purchase_order_items")
    .select("*")
    .eq("organization_id", ctx.organization.id)
    .in(
      "purchase_order_id",
      rows.map((r) => r.id),
    )
    .order("product_id", { ascending: true });
  if (itemsErr)
    throw new Error(`Failed loading purchase order items: ${itemsErr.message}`);

  const actorIds = [
    ...new Set(
      rows
        .flatMap((r) => [
          r.created_by,
          r.last_edited_by,
          r.approved_by,
          r.rejected_by,
          r.cancelled_by,
        ])
        .filter((v): v is string => Boolean(v)),
    ),
  ];
  const actorMap = new Map<string, { fullName: string; email: string }>();
  if (actorIds.length > 0) {
    const { data: profiles, error: profileErr } = await supabase
      .from("user_profiles")
      .select("id, full_name, email")
      .in("id", actorIds);
    if (profileErr)
      throw new Error(`Failed loading actor profiles: ${profileErr.message}`);
    for (const p of profiles ?? []) {
      actorMap.set(p.id, { fullName: p.full_name, email: p.email });
    }
  }

  const itemsByPoId = new Map<string, typeof itemRows>();
  for (const item of itemRows ?? []) {
    const list = itemsByPoId.get(item.purchase_order_id) ?? [];
    list.push(item);
    itemsByPoId.set(item.purchase_order_id, list);
  }

  const purchaseOrders: PurchaseOrderView[] = rows.map((row) => {
    const supplier = supplierMap.get(row.supplier_id);
    const branch = branchMap.get(row.destination_branch_id);
    const items: PurchaseOrderItemView[] = (itemsByPoId.get(row.id) ?? []).map((item) => {
      const product = productMap.get(item.product_id);
      return {
        id: item.id,
        productId: item.product_id,
        sku: product?.sku ?? "UNKNOWN",
        productName: product?.name ?? "Archived or unknown SKU",
        orderedQty: item.ordered_qty,
        receivedQty: item.received_qty,
        unitCostMinor: item.unit_cost_minor,
        lineTotalMinor: item.line_total_minor,
      };
    });

    return {
      id: row.id,
      status: row.status,
      supplierId: row.supplier_id,
      supplierCode: supplier?.code ?? "?",
      supplierName: supplier?.name ?? "Unknown supplier",
      destinationBranchId: row.destination_branch_id,
      destinationBranchCode: branch?.code ?? "?",
      destinationBranchName: branch?.name ?? "Unknown branch",
      totalMinor: row.total_minor,
      currencyCode: row.currency_code,
      currencyMinorUnits: row.currency_minor_units,
      isInternalOnly: row.is_internal_only,
      sourceProposalId: row.source_proposal_id,
      createdBy: row.created_by,
      createdByLabel:
        actorDisplay(row.created_by, actorMap) ?? row.created_by.slice(0, 8),
      lastEditedBy: row.last_edited_by,
      approvedBy: row.approved_by,
      approvedByLabel: actorDisplay(row.approved_by, actorMap),
      approvedAt: row.approved_at,
      rejectedBy: row.rejected_by,
      rejectedByLabel: actorDisplay(row.rejected_by, actorMap),
      rejectedAt: row.rejected_at,
      rejectionReason: row.rejection_reason,
      cancelledBy: row.cancelled_by,
      cancelledAt: row.cancelled_at,
      cancellationReason: row.cancellation_reason,
      version: row.version,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      items,
      receiptCount: receiptCounts.get(row.id) ?? 0,
      permissions: evaluatePurchaseOrderPermissions({
        role: ctx.role,
        userId: ctx.user.id,
        assignedBranchIds: ctx.assignedBranchIds,
        status: row.status,
        destinationBranchId: row.destination_branch_id,
        createdBy: row.created_by,
        lastEditedBy: row.last_edited_by,
        approvedBy: row.approved_by,
      }),
    };
  });

  return {
    branches,
    suppliers,
    supplierProducts,
    productOptions,
    purchaseOrders,
    statusCounts,
    totalCount,
    page,
    pageSize,
    totalPages,
  };
}

/** Returns the default internal unit cost for a supplier/SKU pair. */
export function defaultUnitCostMinor(
  supplierProducts: ReadonlyArray<SupplierProductView>,
  supplierId: string,
  productId: string,
): number | null {
  const mapping =
    supplierProducts.find(
      (sp) => sp.supplierId === supplierId && sp.productId === productId && sp.isActive,
    ) ??
    supplierProducts.find(
      (sp) => sp.supplierId === supplierId && sp.productId === productId,
    );
  return mapping?.defaultUnitCostMinor ?? null;
}
