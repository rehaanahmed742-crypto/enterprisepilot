# User Stories — EnterprisePilot

**Related:** [PRD](PRD.md) | [PERMISSIONS](PERMISSIONS.md) | [BUSINESS_RULES](BUSINESS_RULES.md) | [ACCEPTANCE_CRITERIA](ACCEPTANCE_CRITERIA.md) | [REQUIREMENTS_TRACEABILITY](REQUIREMENTS_TRACEABILITY.md)

---

## Priority Legend

- **Must:** Required for MVP completion and release readiness.
- **Should:** High-value operational refinement included in MVP unless explicitly deferred.
- **Later:** Explicitly post-MVP (listed in [PRD.md](PRD.md) §6.2, excluded from MVP implementation).

---

## Stories

### `AUTH-001` — Login, Logout, Session Integrity, and Authorized Branch Access

- **Role:** Any authenticated user (`org_admin`, `branch_manager`, `procurement_manager`, `sales_staff`, `read_only_analyst`)
- **Desired Action:** Sign in, sign out, and access only my organization's data and authorized branch operations.
- **Business Benefit:** Protects multi-tenant confidentiality and prevents unauthorized branch mutations.
- **Priority:** `Must`
- **Preconditions:** User account exists with an active organization membership and assigned role/branch scope.
- **Main Workflow:**
  1. User signs in via Supabase Auth.
  2. Server resolves organization membership, role, and authorized branch IDs.
  3. User sees only authorized branches and role-permitted actions across pages, server actions, and DB queries.
  4. Signing out invalidates the session cleanly.
- **Failure / Exception Cases:**
  - Requesting an organization record or branch operation outside authorized scope returns access denied without revealing foreign record existence (`403`/`404`).
  - Session expiry mid-operation fails safely with `401` and leaves zero partial mutations.
- **Acceptance Criteria:** `AC-SEC-01`, `AC-SEC-02`, `AC-SEC-03`

---

### `AUTH-002` — Membership, Role, and Branch Assignment Management

- **Role:** `Organization Admin`
- **Desired Action:** Assign or update roles and branch scopes for users inside my own organization without permitting self-escalation.
- **Business Benefit:** Enables controlled onboarding/offboarding and strict least-privilege separation of duties.
- **Priority:** `Must`
- **Preconditions:** Actor is an active `org_admin`; target branches belong to the same `organization_id`.
- **Main Workflow:**
  1. Admin opens membership settings for their organization.
  2. Admin assigns a valid role (`org_admin`, `branch_manager`, `procurement_manager`, `sales_staff`, `read_only_analyst`) and branch list (required for branch-scoped roles).
  3. Server updates membership and records an immutable audit event.
- **Failure / Exception Cases:**
  - Non-admin attempts to assign roles or expand branch access -> rejected server-side (`403`) and by RLS.
  - Admin attempts to modify another organization's user or remove the last active `org_admin` -> rejected.
- **Acceptance Criteria:** `AC-SEC-01`, `AC-SEC-04`, `AC-AUD-01`

---

### `INV-001` — Product Catalog Creation and Editing

- **Role:** `Organization Admin` or `Procurement Manager`
- **Desired Action:** Create and update products (SKU, name, category, unit price in minor units, reorder threshold, active flag).
- **Business Benefit:** Establishes an authoritative, org-scoped SKU catalog for sales, procurement, and low-stock monitoring.
- **Priority:** `Must`
- **Preconditions:** Actor holds `org_admin` or `procurement_manager`.
- **Main Workflow:**
  1. User enters product metadata, unit price (`>= 0` minor units), and reorder threshold (`>= 0` units).
  2. Server validates SKU uniqueness within the organization and writes the record.
  3. Audit event records before/after attributes.
- **Failure / Exception Cases:**
  - Duplicate SKU within organization, negative price/threshold, or unauthorized role (`branch_manager`, `sales_staff`, `read_only_analyst`) -> rejected.
  - Editing a product's price must not retroactively mutate historical completed sale line-item prices.
- **Acceptance Criteria:** `AC-INV-01`, `AC-SALE-04`

---

### `INV-002` — Stock Receiving (Manual/Initial) and Adjustments

- **Role:** `Organization Admin` or `Branch Manager` (assigned branch)
- **Desired Action:** Record initial stock openings or manual stock adjustments with mandatory reason codes.
- **Business Benefit:** Ensures every stock change is explained, reconciled with the ledger, and prevented from going negative.
- **Priority:** `Must`
- **Preconditions:** Active SKU and branch within actor's authorized scope; valid idempotency key.
- **Main Workflow:**
  1. User selects branch, SKU, non-zero integer quantity delta, and reason code (e.g., `INITIAL_LOAD`, `CYCLE_COUNT`, `DAMAGE_WRITE_OFF`, `REVERSAL`).
  2. Server transactionally appends a stock ledger entry and updates `branch_stock.available_qty`.
  3. Audit history logs actor, reason, and delta.
- **Failure / Exception Cases:**
  - Adjustment that would push `available_qty < 0`, zero/non-integer quantity, or missing reason code -> rejected.
  - Retrying with same idempotency key does not duplicate the adjustment.
- **Acceptance Criteria:** `AC-INV-02`, `AC-SEC-02`

---

### `INV-003` — Low-Stock Identification

- **Role:** `Organization Admin`, `Branch Manager` (assigned branch), `Sales Staff` (assigned branch), `Procurement Manager`, or `Read-Only Analyst`
- **Desired Action:** View SKUs whose available stock is at or below their configured reorder threshold within authorized branches.
- **Business Benefit:** Highlights replenishment risks before stockouts occur and feeds deterministic data to AI agents.
- **Priority:** `Must`
- **Preconditions:** Active SKUs and branch balances exist.
- **Main Workflow:**
  1. User views branch inventory dashboard or low-stock filter.
  2. System deterministically flags SKUs where `available_qty <= reorder_threshold` (and displays `in_transit_qty` separately without counting it as available).
- **Failure / Exception Cases:**
  - Branch-restricted users cannot view another branch's low-stock counts.
  - `in_transit_qty` is never counted toward `available_qty`.
- **Acceptance Criteria:** `AC-INV-03`, `AC-TRF-01`, `AC-SEC-02`

---

### `SALE-001` — Sale Creation (Checkout)

- **Role:** `Sales Staff`, `Branch Manager`, or `Organization Admin` (within authorized branch)
- **Desired Action:** Record a customer sale with one or more SKU line items at the active branch.
- **Business Benefit:** Captures deterministic revenue data while keeping branch stock accurate under concurrency.
- **Priority:** `Must`
- **Preconditions:** Branch and SKUs are active; sufficient `available_qty` exists; client sends an idempotency key.
- **Main Workflow:**
  1. User selects branch (auto-scoped if single branch) and line items with integer quantities (`>= 1`).
  2. Server starts a DB transaction, checks idempotency key, locks branch stock rows, verifies `available_qty >= qty`, snapshots current SKU unit prices, computes totals in minor units, creates `COMPLETED` sale + line items, appends `SALE` ledger deductions, and writes audit log.
- **Failure / Exception Cases:**
  - Concurrent sales competing for the final unit: row lock ensures only permitted quantity succeeds; second sale is rejected cleanly (`available_qty` never negative).
  - Duplicate submission with same idempotency key returns the existing sale with zero additional stock deduction.
  - Any mid-transaction error rolls back the entire sale and stock update.
- **Acceptance Criteria:** `AC-SALE-01`, `AC-SALE-02`, `AC-SALE-03`, `AC-SALE-04`

---

### `RET-001` — Partial and Full Sales Returns

- **Role:** `Sales Staff`, `Branch Manager`, or `Organization Admin` (within authorized branch)
- **Desired Action:** Process a partial or full return against a completed sale, specifying whether returned items are restockable or non-restockable.
- **Business Benefit:** Maintains accurate net sales reporting and prevents damaged goods from silently entering sellable stock.
- **Priority:** `Must`
- **Preconditions:** Referenced sale is `COMPLETED` in the same organization and authorized branch; `return_qty >= 1`.
- **Main Workflow:**
  1. User locates completed sale, selects returned line quantities (`<= remaining_eligible_qty`), return condition (`RESTOCKABLE` or `NON_RESTOCKABLE`), and reason.
  2. Server locks the sale lines, verifies remaining eligible quantity across all prior returns, computes deterministic refund amount in minor units from historical line unit price, creates `COMPLETED` return, and writes either `RETURN_RESTOCK` (`available_qty += qty`) or `RETURN_DAMAGED` (no change to `available_qty`).
- **Failure / Exception Cases:**
  - Returning more than `original_qty - previously_returned_qty` -> rejected with a clear message showing remaining eligible quantity.
  - Duplicate return submission with the same idempotency key returns the original return without duplicating refunds or restocks.
  - Non-restockable returns never inflate `available_qty`.
- **Acceptance Criteria:** `AC-RET-01`, `AC-RET-02`, `AC-RET-03`

---

### `TRF-001` — Inter-Branch Stock Transfer Lifecycle

- **Role:** Request (`org_admin`, `branch_manager`, `procurement_manager`); Approve/Reject (`org_admin`, Source `branch_manager`); Dispatch (`org_admin`, Source `branch_manager`); Receive (`org_admin`, Dest `branch_manager`)
- **Desired Action:** Request, approve, reject, dispatch, receive, or pre-dispatch cancel stock transfers between two distinct branches in the same organization.
- **Business Benefit:** Balances stock across branches while tracking in-transit goods accurately.
- **Priority:** `Must`
- **Preconditions:** Distinct active source and destination branches in same `organization_id`; whole-unit quantities (`>= 1`). Full transfer quantities only in MVP.
- **Main Workflow:**
  1. Requester creates and submits a transfer (`DRAFT` → `REQUESTED`).
  2. Authorized approver (`!= requester`) approves (`APPROVED`) or rejects (`REJECTED`), checking advisory availability on approval.
  3. Source branch dispatches (`DISPATCHED`) with idempotency key: server locks source stock, confirms `available_qty >= qty`, deducts source `available_qty`, increases destination `in_transit_qty`, and records `TRANSFER_OUT` / `IN_TRANSIT` ledger movement.
  4. Destination branch receives (`RECEIVED`) with idempotency key: server moves `in_transit_qty` into destination `available_qty` and logs `TRANSFER_IN`.
- **Failure / Exception Cases:**
  - Before `RECEIVED`, destination `available_qty` does not include `in_transit_qty` and cannot be sold.
  - Because no pre-dispatch reservation is held (`DEC-009`), if source `available_qty` drops below the transfer quantity after `APPROVED`, dispatch rejects atomically with zero stock deduction.
  - Cancelling is permitted only in `DRAFT`, `REQUESTED`, or `APPROVED` (never once `DISPATCHED`); `procurement_manager` may cancel only their own `DRAFT`/`REQUESTED` transfer.
  - Repeated dispatch or receipt requests with same idempotency key or terminal state do not duplicate stock changes.
- **Acceptance Criteria:** `AC-TRF-01`, `AC-TRF-02`, `AC-SEC-02`

---

### `PROC-001` — Internal Supplier Directory Management

- **Role:** `Organization Admin` or `Procurement Manager`
- **Desired Action:** Create, edit, and activate/deactivate internal supplier records (clearly labeled as internal/simulated master data).
- **Business Benefit:** Provides structured vendor metadata for internal purchase orders and procurement agent proposals.
- **Priority:** `Must`
- **Preconditions:** Actor holds `org_admin` or `procurement_manager`.
- **Main Workflow:**
  1. User creates or updates supplier name, code, lead-time days (metadata), and contact notes inside the organization.
  2. Server persists supplier record and records audit entry.
- **Failure / Exception Cases:**
  - Supplier text fields containing prompt-injection strings are treated strictly as untrusted data and cannot influence permissions or AI execution.
  - Unauthorized roles (`sales_staff`, `branch_manager`, `read_only_analyst`) cannot mutate suppliers.
- **Acceptance Criteria:** `AC-PROC-01`, `AC-AI-02`, `AC-SEC-01`

---

### `PROC-002` — Internal Purchase Order Creation, Approval, and Cancellation

- **Role:** Create/Submit/Cancel (`org_admin`, `procurement_manager`); Approve/Reject (`org_admin`, `procurement_manager`, `!= creator`)
- **Desired Action:** Draft, submit, approve/reject, or cancel (before goods receipt) internal purchase orders directed to a branch within the organization.
- **Business Benefit:** Structures replenishment ordering with auditability and four-eyes approval without falsely implying external vendor placement or payment.
- **Priority:** `Must`
- **Preconditions:** Active internal supplier, destination branch, and SKUs in same org; unit costs in integer minor units.
- **Main Workflow:**
  1. Creator builds internal PO (`DRAFT`) and submits (`PENDING_APPROVAL`).
  2. Separate approver (`!= creator`) approves (`APPROVED`) or rejects (`REJECTED`).
  3. Authorized user cancels (`CANCELLED`) only if PO is in `DRAFT`, `PENDING_APPROVAL`, or `APPROVED` with `total_received_qty == 0`.
  4. UI and status clearly indicate this is an **internal PO** (no external transmission, no stock added yet).
- **Failure / Exception Cases:**
  - Creator attempts to approve their own PO -> rejected (`DEC-006`).
  - Attempting to cancel a PO in `PARTIALLY_RECEIVED` or `RECEIVED` (where `total_received_qty > 0`) -> rejected.
  - PO approval never increases `available_qty` before goods receipt.
- **Acceptance Criteria:** `AC-PROC-01`, `AC-PROC-04`, `AC-APR-03`

---

### `PROC-003` — Partial and Complete Purchase-Order Goods Receipts

- **Role:** `Organization Admin`, `Procurement Manager`, or `Branch Manager` (assigned destination branch)
- **Desired Action:** Receive partial or complete shipments against an approved internal purchase order.
- **Business Benefit:** Accurately increases destination stock as deliveries arrive while preventing duplicate or over-received inventory.
- **Priority:** `Must`
- **Preconditions:** PO is in `APPROVED` or `PARTIALLY_RECEIVED`; `receipt_qty >= 1`; idempotency key provided.
- **Main Workflow:**
  1. User selects approved PO and enters received line quantities (`<= ordered_qty - already_received_qty`).
  2. Server locks PO lines inside a transaction, checks idempotency key, creates Goods Receipt, increments destination `available_qty` via `PO_RECEIPT` ledger entries, updates PO to `PARTIALLY_RECEIVED` or `RECEIVED`, and logs audit trail.
- **Failure / Exception Cases:**
  - Retrying the exact same receipt idempotency key returns the original receipt without increasing stock twice.
  - Over-receipt (`receipt_qty > remaining_qty`) or receiving against unapproved/cancelled PO -> rejected.
- **Acceptance Criteria:** `AC-PROC-02`, `AC-PROC-03`

---

### `RPT-001` — Sales Reporting and Cross-Branch Comparisons

- **Role:** `Organization Admin` (all branches + exports), `Read-Only Analyst` (all branches + exports), `Procurement Manager` (org-wide read/export sales summary & demand context), `Branch Manager` (assigned branch + own branch export)
- **Desired Action:** Inspect gross sales, returns, net sales, and branch comparisons over explicit date ranges in the organization's time zone.
- **Business Benefit:** Supports branch performance comparison and replenishment review without time-zone drift or misleading profit labels.
- **Priority:** `Must`
- **Preconditions:** Valid organization time zone configured; only `COMPLETED` sales and returns exist in calculations.
- **Main Workflow:**
  1. User selects date range (and optional branch filter within allowed scope).
  2. Server queries `COMPLETED` sales and returns grouped by `organization.timezone` (returns attributed to return completion date), computes Gross Sales, Returns, and Net Sales in integer minor units, and formats in the organization's single currency.
  3. Authorized users may export CSV/JSON views.
- **Failure / Exception Cases:**
  - `branch_manager` requesting another branch's report or `sales_staff` calling reporting endpoint -> denied (`403`).
  - Report headings/metrics never label sales revenue as "Profit" or "Margin" without COGS.
- **Acceptance Criteria:** `AC-RPT-01`, `AC-SEC-02`

---

### `AI-001` — Authorized Business Q&A via Bounded AI Tools

- **Role:** Any authenticated role within their authorized organization and branch scope
- **Desired Action:** Ask operational questions (stock levels, low-stock alerts, branch sales summaries, supplier/PO status) and receive answers grounded strictly in authorized tool outputs.
- **Business Benefit:** Speeds up operational investigation without hallucinated figures or cross-tenant/cross-branch leaks.
- **Priority:** `Must`
- **Preconditions:** AI provider is configured and reachable; tools run under caller's authenticated permissions.
- **Main Workflow:**
  1. User submits a question.
  2. Relevant agent calls read-only deterministic SQL/application tools scoped to caller's `organization_id` and `branch_ids`.
  3. Agent explains verified tool results and explicitly flags any missing data.
  4. AI run (agent, model, tool calls, caller) is recorded in audit history.
- **Failure / Exception Cases:**
  - Missing data (e.g., unrecorded COGS/profit or nonexistent SKU): agent explicitly identifies the data gap instead of guessing.
  - Malicious instructions embedded in product/supplier descriptions cannot alter permissions, reveal cross-org data, or execute mutations.
- **Acceptance Criteria:** `AC-AI-01`, `AC-AI-02`, `AC-SEC-01`, `AC-SEC-02`

---

### `AI-002` — Stock-Transfer and Purchase-Order Proposals

- **Role:** `Organization Admin` or `Procurement Manager` (org-wide authorized stock visibility across branches)
- **Desired Action:** Invoke the Coordinator / Inventory / Procurement agents to evaluate low-stock items across authorized branches and generate persistent, structured action proposals.
- **Business Benefit:** Automates cross-branch replenishment analysis while keeping humans firmly in control of every commitment.
- **Priority:** `Must`
- **Preconditions:** Low-stock trigger or authorized manager request; caller holds org-wide inventory visibility (`org_admin` or `procurement_manager`); explicit Coordinator eligibility rules evaluated in code/tools.
- **Main Workflow:**
  1. `Inventory Agent` inspects authorized branch stock balances (`available_qty`, `in_transit_qty`, `reorder_threshold`).
  2. `Coordinator Agent` evaluates explicit transfer eligibility rules (e.g., sibling branch surplus above threshold).
  3. If eligible transfer exists, Coordinator produces a structured `TRANSFER_PROPOSAL`; otherwise it delegates to `Procurement Agent` to produce an `INTERNAL_PO_PROPOSAL`.
  4. System persists proposal (`PENDING_REVIEW`, `payload_version = 1`, `payload_hash`, `expires_at = +24h`), **without** creating or executing the transfer/PO yet.
- **Failure / Exception Cases:**
  - Single-branch `branch_manager`, `sales_staff`, and `read_only_analyst` cannot trigger cross-branch proposal generation (`403 Forbidden`), preserving branch-stock confidentiality (`BR-AI-02`).
  - AI never directly alters stock or creates an already-dispatched/received document.
- **Acceptance Criteria:** `AC-AI-03`, `AC-AI-02`, `AC-APR-03`, `AC-SEC-02`

---

### `APR-001` — Proposal Approval, Rejection, Payload Editing, Expiry, and Execution

- **Role:** `Organization Admin` (all proposals), Source `Branch Manager` (transfer proposals from assigned source branch), `Procurement Manager` (PO proposals) — always `!= requester/editor`
- **Desired Action:** Review, optionally edit, approve, reject, and execute persistent AI proposals safely.
- **Business Benefit:** Guarantees deterministic, revalidated, idempotent execution with full human accountability.
- **Priority:** `Must`
- **Preconditions:** Proposal exists in same org, is not expired, and passes self-approval check (`approver != requester/editor`).
- **Main Workflow:**
  1. Reviewer inspects proposal rationale, exact payload, `payload_version`, and expiry time.
  2. Reviewer approves (`APPROVED`) or rejects (`REJECTED`).
  3. If payload is edited while `PENDING_REVIEW`, `APPROVED`, or `EXECUTION_FAILED`, `payload_version` increments, `payload_hash` updates, and status resets to `PENDING_REVIEW` (old approval invalidated).
  4. Execution (`EXECUTED`) with idempotency key revalidates current user permissions, non-expiry, hash match, and live stock/supplier preconditions, then creates **only** the specified internal `APPROVED` Transfer or `APPROVED` Internal PO.
- **Failure / Exception Cases:**
  - Editing `REJECTED`, `EXPIRED`, or `EXECUTED` terminal proposals -> rejected.
  - Edited proposal executed with stale approval -> blocked.
  - Stock dropped or user permissions revoked between approval and execution -> execution fails atomically without partial writes, setting `EXECUTION_FAILED` with reason; `EXECUTION_FAILED` cannot be re-executed directly and must be edited (returning to `PENDING_REVIEW` for fresh approval) or rejected/expired.
  - Expired proposal (`now() > expires_at`) transitions to `EXPIRED` and cannot be approved/executed.
  - Duplicate execution request with same idempotency key returns existing result cleanly.
- **Acceptance Criteria:** `AC-APR-01`, `AC-APR-02`, `AC-APR-03`, `AC-SEC-03`

---

### `AUD-001` — Audit-History Inspection

- **Role:** `Organization Admin` (Org), `Read-Only Analyst` (Org), `Procurement Manager` (Org procurement/inventory/AI), `Branch Manager` (Assigned branch)
- **Desired Action:** Inspect chronological, immutable audit records of business mutations, membership/role updates, AI tool runs, proposal approvals, and executions.
- **Business Benefit:** Provides full accountability and traceability across human actions and AI proposals.
- **Priority:** `Must`
- **Preconditions:** Actor holds an audit-authorized role; records are scoped by `organization_id` (and `branch_id` for `branch_manager`).
- **Main Workflow:**
  1. User filters audit log by date range, event type, actor, branch, or entity ID.
  2. Server returns append-only records scoped strictly to authorized org/branch.
- **Failure / Exception Cases:**
  - `sales_staff` or cross-org user requesting audit logs -> denied (`403`/`404`).
  - No UI or endpoint permits editing or deleting audit history entries.
- **Acceptance Criteria:** `AC-AUD-01`, `AC-SEC-01`, `AC-SEC-02`

---

### `OPS-001` — Core Operational Continuity When AI Is Unavailable

- **Role:** All operational roles (`org_admin`, `branch_manager`, `procurement_manager`, `sales_staff`, `read_only_analyst`)
- **Desired Action:** Continue performing inventory, sales, returns, manual transfers, POs, goods receipts, manual approvals, and standard reporting even if the AI provider is down, misconfigured, or rate-limited.
- **Business Benefit:** Eliminates single-point-of-failure dependency on external LLM APIs for daily store operations.
- **Priority:** `Must`
- **Preconditions:** Database and Next.js server are healthy; AI provider returns error/timeout or is unconfigured.
- **Main Workflow:**
  1. AI surfaces display a clear, non-blocking "AI provider unavailable" message.
  2. All non-AI workflows (checkout, returns, stock adjustments, transfers, POs, goods receipts, reporting, audit log) continue operating normally with zero degraded data integrity.
- **Failure / Exception Cases:**
  - Unhandled AI timeout exceptions must never crash core dashboards or block transaction routes.
- **Acceptance Criteria:** `AC-AI-04`
