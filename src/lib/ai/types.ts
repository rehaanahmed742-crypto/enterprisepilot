import { z } from "zod";

/** Trusted caller scope. Always derived from the server session, never from LLM input. */
export interface AgentScope {
  userId: string;
  organizationId: string;
  role:
    | "org_admin"
    | "branch_manager"
    | "procurement_manager"
    | "sales_staff"
    | "read_only_analyst";
  branchIds: string[];
  /** Explicit server grant; a selected branch must always set this false. */
  organizationWide?: boolean;
}

export type AgentName =
  "inventory" | "procurement" | "sales_intelligence" | "coordinator";

/** Narrow tool allowlists. Agents cannot invoke tools outside their mandate. */
export const AGENT_TOOLS: Record<AgentName, readonly string[]> = {
  inventory: ["low_stock", "stock_balances"],
  procurement: ["low_stock", "stock_balances", "pending_operations"],
  sales_intelligence: ["sales_summary", "best_sellers"],
  coordinator: [
    "low_stock",
    "stock_balances",
    "sales_summary",
    "best_sellers",
    "pending_operations",
  ],
};

export const EvidenceRefSchema = z.object({
  sourceType: z.enum([
    "stock_ledger",
    "branch_stock",
    "sale",
    "return",
    "purchase_order",
    "transfer",
    "report",
  ]),
  sourceId: z.string().uuid(),
  summary: z.string().max(300),
});
export type EvidenceRef = z.infer<typeof EvidenceRefSchema>;

export const AgentAnswerSchema = z.object({
  answer: z.string().min(1).max(2000),
  evidence: z.array(EvidenceRefSchema).max(20),
  missingData: z.array(z.string().max(300)).max(10),
  toolCalls: z.array(z.string().max(80)).max(20),
});
export type AgentAnswer = z.infer<typeof AgentAnswerSchema>;

export const TransferProposalPayloadSchema = z.object({
  type: z.literal("TRANSFER_PROPOSAL"),
  sourceBranchId: z.string().uuid(),
  targetBranchId: z.string().uuid(),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(1_000_000_000),
      }),
    )
    .min(1)
    .max(200),
  rationale: z.string().min(1).max(2000),
  evidence: z.array(EvidenceRefSchema).max(20),
});
export type TransferProposalPayload = z.infer<typeof TransferProposalPayloadSchema>;

export const PurchaseProposalPayloadSchema = z.object({
  type: z.literal("INTERNAL_PO_PROPOSAL"),
  targetBranchId: z.string().uuid(),
  supplierId: z.string().uuid(),
  lines: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(1_000_000_000),
        unitCostMinor: z.number().int().min(0).max(9_007_199_254_740_991),
      }),
    )
    .min(1)
    .max(200),
  rationale: z.string().min(1).max(2000),
  evidence: z.array(EvidenceRefSchema).max(20),
});
export type PurchaseProposalPayload = z.infer<typeof PurchaseProposalPayloadSchema>;

export const ProposalPayloadSchema = z.discriminatedUnion("type", [
  TransferProposalPayloadSchema,
  PurchaseProposalPayloadSchema,
]);
export type ProposalPayload = z.infer<typeof ProposalPayloadSchema>;

export interface AgentRunResult {
  mode: "live" | "mock";
  provider: string;
  modelId: string;
  output: AgentAnswer | ProposalPayload;
  durationMs: number;
  toolCalls: string[];
  degradedReason?: string;
  promptTokens?: number | null;
  completionTokens?: number | null;
}
