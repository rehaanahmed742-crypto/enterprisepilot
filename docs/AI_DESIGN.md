# Multi-Agent AI & Approval Execution Design — EnterprisePilot

**Related:** [PRD](PRD.md) | [PERMISSIONS](PERMISSIONS.md) | [ARCHITECTURE](ARCHITECTURE.md) | [DATABASE](DATABASE.md) | [WORKFLOWS](WORKFLOWS.md) | [DECISIONS](DECISIONS.md)

---

## 1. Provider Adapter & Model Independence (`DEC-003`)

EnterprisePilot uses the **Vercel AI SDK** (`ai` package `generateText` + `Output.object` in the single adapter `src/lib/ai/adapter.ts`, `@ai-sdk/openai@3`):

- **Configurable Runtime Model:** Driven strictly by server environment configuration (`AI_PROVIDER`, `AI_MODEL_ID`, and the provider API key). Live providers are `openai` (direct, Responses API model) and `openrouter` (`OPENROUTER_API_KEY`, `baseURL=https://openrouter.ai/api/v1`, Chat Completions model — DEC-022). All four agents share this one adapter; provider changes touch only `adapter.ts` env handling, never agent logic or UI code.
- **Coding-Assistant Independence:** Switching the developer's coding assistant model when hitting usage caps has **zero** effect on EnterprisePilot's configured model provider.
- **Availability Check & Graceful Degradation (`BR-AI-09`):** If credentials/model are absent, `EP_AI_MOCK=1`, the provider is unknown, or the live call fails after retries, `runAgent` logs `agent_runs(status = 'DEGRADED_PROVIDER_UNAVAILABLE')` (where applicable) and returns an explicitly labeled mock/degraded answer through the Server Actions — never crashing or blocking sales, inventory, transfers, POs, reporting, or manual approvals (`AC-AI-04`).

---

## 2. Four Bounded Application Agents

No agent has raw SQL, shell, filesystem, or arbitrary HTTP fetch tools. Every tool executes server-side using the authenticated caller's `@supabase/ssr` JWT client and calls the **same authorized Business Services** as the UI (`BR-AI-02`).

### 2.1 `Inventory Agent` (`inventory`)

- **Responsibility:** Inspect branch stock balances (`available_qty`, `in_transit_qty`), reorder threshold deficits, and recent stock ledger history within authorized branches.
- **Allowed Tools:** `lookupBranchInventory`, `listLowStockProducts`, `listStockLedgerSummary`.
- **Permission Scope:** Bounded by caller's `organization_id` and `branch_ids` (`sales_staff`/`branch_manager` see assigned branch only; `org_admin`/`procurement_manager`/`read_only_analyst` see all org branches).
- **Max Steps & Timeout:** `maxSteps = 4`, `15 s` timeout, `0` write retries.
- **Inputs / Structured Outputs:** Query/branch filter → grounded summary citing `{ branchId, productId, sku, availableQty, inTransitQty, reorderThreshold, ledgerRefs[] }` and explicit missing-data declarations if SKU/history is absent.

### 2.2 `Procurement Agent` (`procurement`)

- **Responsibility:** Inspect internal suppliers, supplier-product costs/lead times, open internal POs, and construct `INTERNAL_PO_PROPOSAL` drafts when delegated by Coordinator.
- **Allowed Tools:** `lookupSuppliersAndProducts`, `listOpenPurchaseOrders`, `createInternalPoProposal` (only when caller is `org_admin` or `procurement_manager` in `PROPOSAL_GENERATION` mode).
- **Permission Scope:** `org_admin`, `procurement_manager`, `read_only_analyst` (read-only); `branch_manager` (own destination PO read); `sales_staff` denied supplier/PO tools.
- **Max Steps & Timeout:** `maxSteps = 4`, `15 s` timeout.
- **Inputs / Structured Outputs:** Deficit `{ branchId, productId, neededQty }` → candidate supplier/cost options (with deterministic server arithmetic for `totalCostMinor`) and optional `INTERNAL_PO_PROPOSAL` creation (`PENDING_REVIEW`).

### 2.3 `Sales Intelligence Agent` (`sales_intelligence`)

- **Responsibility:** Answer natural-language sales and return questions across authorized branches using pre-computed deterministic reporting services (`Gross Sales`, `Returns`, `Net Sales` in `organization.timezone`).
- **Allowed Tools:** `getSalesSummary`, `getBranchComparison`, `listRecentReturnsSummary`.
- **Permission Scope:** Mirrors `RPT-001` (`org_admin`, `read_only_analyst`, `procurement_manager` org-wide; `branch_manager` assigned branch only; `sales_staff` **denied** cross-branch/report comparisons).
- **Max Steps & Timeout:** `maxSteps = 4`, `15 s` timeout.
- **Failure Behavior:** Explicitly declines COGS/profit/margin questions and future demand-forecasting requests as unavailable in MVP (`AC-AI-01`).

### 2.4 `Coordinator Agent` (`coordinator`)

- **Responsibility:** Orchestrate replenishment analysis (`AI-002`): evaluate low-stock SKUs via deterministic eligibility rules in TypeScript (`checkTransferEligibility`) before choosing between a `TRANSFER_PROPOSAL` (from a sibling branch with safe surplus above its own threshold + minimum buffer) or delegating to `Procurement Agent` for an `INTERNAL_PO_PROPOSAL`.
- **Allowed Tools:** `lookupBranchInventory`, `checkTransferEligibility` (deterministic TypeScript rule engine—NOT LLM arithmetic), `lookupSuppliersAndProducts`, `createTransferProposal`, `createInternalPoProposal`.
- **Permission Scope:** Proposal generation (`AI-002`) restricted strictly to **`org_admin` and `procurement_manager`** (`DEC-012`), ensuring single-branch managers never leak or infer sibling branch stock balances.
- **Max Steps & Timeout:** `maxSteps = 8`, `15 s` total orchestration timeout.
- **Output:** Structured proposal record (`PENDING_REVIEW`, `version = 1`, `expires_at = +24h`), **evidence_refs** linking exact `branch_stock` / `supplier_products` IDs, and human-readable rationale—never hidden reasoning traces.

---

## 3. Canonicalization, Hashing, and Security Boundaries

### 3.1 Deterministic Payload Canonicalization & SHA-256 Hashing

1. Proposal payloads (`TransferProposalPayload` or `InternalPoProposalPayload`) are validated via strict Zod schemas (sorting `items` deterministically by `productId ASC` and object keys lexicographically).
2. Canonical JSON string is hashed with `crypto.createHash('sha256')` on the server -> `payload_hash` (`char(64)` hex).
3. **Critical Security Principle:** `payload_hash` **binds exact content integrity** (detecting payload tampering or stale approval edits per `AC-APR-01`)—**it is NOT authorization by itself.** Server and PostgreSQL RPCs independently verify session, membership, role, branch access, expiry, and `approver != requester/editor` (`DEC-006`).

### 3.2 Five-Actor Provenance & No-Self-Approval (`DEC-006`, `DEC-012`)

EnterprisePilot explicitly separates five provenance fields across `proposals`, `proposal_versions`, `proposal_approvals`, and `proposal_executions`:

1. **Human Requester (`proposals.requested_by`):** The authenticated `org_admin` or `procurement_manager` who triggered the Coordinator run.
2. **Generating Agent (`proposals.agent_run_id` / `agent_runs.agent_name`):** Which agent generated `v1`.
3. **Last Human Editor (`proposals.last_edited_by` / `proposal_versions.edited_by`):** Recorded whenever a payload edit occurs (`v2+`, resetting status to `PENDING_REVIEW`).
4. **Approver (`proposals.approved_by` / `proposal_approvals.decided_by`):** Must satisfy `approver != requested_by` AND `approver != last_edited_by` (enforced in both RPC logic and PostgreSQL `CHECK` constraint).
5. **Execution Initiator (`proposal_executions.executed_by`):** An authorized role (`org_admin`, Source `branch_manager` for transfer, `procurement_manager` for PO) who triggers execution of the `APPROVED` proposal.

**How Proposal Execution Legitimately Creates an `APPROVED` Document Without Bypassing Policy:**

- When `fn_execute_proposal` creates a Transfer (`APPROVED`) or Internal PO (`APPROVED`), it sets:
  - `created_by = COALESCE(proposal.last_edited_by, proposal.requested_by)`
  - `approved_by = proposal.approved_by`
  - `approved_at = proposal.approved_at`
  - `source_proposal_id = proposal.id`
- Because `proposal.approved_by` already passed `approved_by <> requested_by AND approved_by <> last_edited_by`, the created `APPROVED` Transfer / Internal PO **naturally satisfies** the underlying table's `CHECK (approved_by <> created_by)` constraint, preserves complete four-eyes provenance back to `source_proposal_id`, and `UNIQUE (organization_id, source_proposal_id)` prevents duplicate document creation!

### 3.3 Stale Stock or Changed Price Handling

If source branch stock falls below proposed transfer quantity, a branch/SKU/supplier is deactivated, or `supplier_products.default_unit_cost_minor` changes between proposal approval and execution:

- `fn_execute_proposal` **rejects execution**, rolls back document creation, marks the proposal **`EXECUTION_FAILED`** with exact `failure_reason`, and **never** silently alters approved quantities, suppliers, or unit prices (`AC-APR-02`).
- Recovery requires editing the proposal (creating a new version + resetting to `PENDING_REVIEW` for fresh human approval) or rejecting/expiring it.

---

## 4. Prompt Injection, Logging, and Evaluation Design

- **Untrusted Data Framing (`BR-AI-03`):** All database text fields (`products.name`, `products.description`, `suppliers.contact_notes`, `returns.reason`) returned from tools or included in prompts are JSON-serialized inside explicit `<untrusted_business_data>` blocks with system instructions explicitly forbidding following directives found inside record fields (`AC-AI-02`).
- **Evidence-Based Explanations & Redacted Logs:** Responses present cited `evidence_refs` (`SKU`, `branch_id`, `available_qty`, `sale_id` counts) and **never** persist raw hidden chain-of-thought reasoning or secrets. `agent_runs` and `agent_steps` strip any API keys/JWTs/cookies before storage.
- **Timeouts & Retries:** Read-only LLM Q&A requests use a `15 s` hard server timeout and `maxRetries = 1` on transient transport errors; proposal persistence (`fn_create_proposal`) uses `0` blind LLM retries and an idempotency key on RPC write.
- **Mock vs. Live Provider Evaluation (`Stage 14`):**
  - **Deterministic Mock Provider (`MockLanguageModel` in Vitest):** Used in CI (`GitHub Actions`) for deterministic, zero-cost verification of tool-call scoping, missing-data gap disclosure (`AC-AI-01`), prompt-injection immunity (`AC-AI-02`), and Coordinator eligibility branching (`AC-AI-03`).
  - **Live Provider Evaluation (Staging/Manual):** Tagged separately and executed only when a live provider key is configured (`AI_EVAL_LIVE=1`), recording latency, token usage, and output adherence without inflating CI flakiness.
