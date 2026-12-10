export type NavIconKey =
  | "overview"
  | "inventory"
  | "transfers"
  | "procurement"
  | "sales"
  | "intelligence"
  | "approvals"
  | "activity"
  | "review"
  | "settings";

export interface NavItem {
  id: NavIconKey;
  label: string;
  href: string;
  plannedStage: string;
  description: string;
  disabledActionLabel: string;
  plannedCapabilities: readonly string[];
}

export const PRIMARY_NAV_ITEMS: readonly NavItem[] = [
  {
    id: "overview",
    label: "Overview",
    href: "/",
    plannedStage: "Stage 05 (Authenticated Shell)",
    description:
      "Authorized organization and branch workspace hub, active session status, and application liveness verification.",
    disabledActionLabel: "Operational modules activate in Stages 06–13",
    plannedCapabilities: [
      "Low-stock summary across authorized branches",
      "Pending approvals queue preview",
      "System liveness and stage readiness status",
    ],
  },
  {
    id: "inventory",
    label: "Inventory",
    href: "/inventory",
    plannedStage: "Stage 06",
    description:
      "SKU catalog governance, branch available and in-transit stock balances, and append-only stock ledger.",
    disabledActionLabel: "Create SKU & Record Adjustment (Stage 06)",
    plannedCapabilities: [
      "Non-negative branch stock projections reconciled with stock_ledger",
      "Manual stock receipts and adjustments with mandatory reason codes",
      "Reorder-threshold low-stock detection excluding in-transit units",
    ],
  },
  {
    id: "transfers",
    label: "Transfers",
    href: "/transfers",
    plannedStage: "Stage 08",
    description:
      "Full-quantity inter-branch stock transfer requests, four-eyes approvals, dispatch, and receipt.",
    disabledActionLabel: "Request Inter-Branch Transfer (Stage 08)",
    plannedCapabilities: [
      "DRAFT → REQUESTED → APPROVED → DISPATCHED → RECEIVED lifecycle",
      "Atomic stock deduction at dispatch into destination in_transit_qty",
      "Pre-dispatch cancellation and idempotent dispatch/receipt steps",
    ],
  },
  {
    id: "procurement",
    label: "Procurement",
    href: "/procurement",
    plannedStage: "Stage 09",
    description:
      "Internal simulated supplier directory, internal purchase orders, and partial or complete goods receipts.",
    disabledActionLabel: "Create Internal Purchase Order (Stage 09)",
    plannedCapabilities: [
      "Internal-only supplier directory and SKU unit-cost mappings",
      "Four-eyes PO approval without premature stock increases",
      "Idempotent partial and complete goods receipts rejecting over-receipt",
    ],
  },
  {
    id: "sales",
    label: "Sales",
    href: "/sales",
    plannedStage: "Stages 07 & 10",
    description:
      "Deterministic checkout, partial/full returns, and organization-timezone sales comparisons.",
    disabledActionLabel: "Record Sale & Process Return (Stage 07)",
    plannedCapabilities: [
      "Atomic concurrent checkout with historical unit price snapshots",
      "Restockable vs. non-restockable returns capped by eligible quantity",
      "Gross Sales, Returns, and Net Sales comparisons in org timezone",
    ],
  },
  {
    id: "intelligence",
    label: "Intelligence",
    href: "/intelligence",
    plannedStage: "Stage 11",
    description:
      "Bounded Inventory, Procurement, Sales Intelligence, and Coordinator AI agents with read-only tools.",
    disabledActionLabel: "Run Coordinator Analysis (Stage 11)",
    plannedCapabilities: [
      "Permission-scoped Q&A grounded strictly in verified business services",
      "Explicit missing-data gap disclosure and prompt-injection defense",
      "Graceful non-blocking fallback when no AI provider is configured",
    ],
  },
  {
    id: "approvals",
    label: "Approvals",
    href: "/approvals",
    plannedStage: "Stages 12 & 13",
    description:
      "Persistent versioned AI proposal review queue, four-eyes approval, expiry checks, and revalidated execution.",
    disabledActionLabel: "Review & Execute Proposals (Stage 12)",
    plannedCapabilities: [
      "SHA-256 payload hashing where edits reset prior approval",
      "Strict approver != requester/editor enforcement",
      "Execution creating only internal APPROVED Transfer or PO documents",
    ],
  },
  {
    id: "activity",
    label: "Activity",
    href: "/activity",
    plannedStage: "Stages 05–13",
    description:
      "Scoped immutable audit history across stock movements, sales, transfers, POs, memberships, and AI runs.",
    disabledActionLabel: "Inspect Scoped Audit History (Stage 13)",
    plannedCapabilities: [
      "Chronological append-only audit records scoped by role and branch",
      "Redacted AI agent run and tool-call execution traces",
      "Direct linkage from proposal approvals to executed internal documents",
    ],
  },
  {
    id: "review",
    label: "Daily Review",
    href: "/review",
    plannedStage: "Stage 13",
    description:
      "Manual daily business review using verified reports and inventory, with dated summaries and actionable exceptions.",
    disabledActionLabel: "Run Manual Daily Review (Stage 13)",
    plannedCapabilities: [
      "Dated summary derived only from deterministic report RPCs",
      "Actionable low-stock and pending-operation exceptions",
      "Redacted agent-run log with explicit missing-data disclosure",
    ],
  },
  {
    id: "settings",
    label: "Settings",
    href: "/settings",
    plannedStage: "Stage 05",
    description:
      "Organization metadata, branch directory, membership roles, and branch assignment administration.",
    disabledActionLabel: "Manage Memberships & Branches (Stage 05)",
    plannedCapabilities: [
      "Supabase Auth session validation and active organization resolution",
      "Organization Admin role and branch assignments with no self-escalation",
      "Single currency minor-unit scale and IANA timezone configuration",
    ],
  },
] as const;

export function getNavItemByHref(href: string): NavItem {
  const match = PRIMARY_NAV_ITEMS.find((item) => item.href === href);
  if (!match) {
    throw new Error(`Unknown navigation route: ${href}`);
  }
  return match;
}
