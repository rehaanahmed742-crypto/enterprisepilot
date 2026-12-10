# Business Rules & Domain Invariants — EnterprisePilot

**Related:** [PRD](PRD.md) | [PERMISSIONS](PERMISSIONS.md) | [USER_STORIES](USER_STORIES.md) | [ACCEPTANCE_CRITERIA](ACCEPTANCE_CRITERIA.md) | [DECISIONS](DECISIONS.md)

Every rule below must be enforced by **server-side application logic and database constraints/policies**—never solely in client UI code.

---

## 1. Security, Tenancy & Audit (`BR-SEC-*`)

- **`BR-SEC-01` (Strict Organization & Branch Isolation):** Every business table carries `organization_id` (and `branch_id` where branch-scoped). UI pages, server handlers, AI tools, and PostgreSQL RLS policies must verify active membership and branch authorization; unauthorized cross-org requests never disclose whether a foreign ID exists.
- **`BR-SEC-02` (No Self-Escalation):** Users cannot assign roles to themselves, modify their own role, change their organization, or expand their own branch list. Only an `org_admin` may manage memberships within their own `organization_id`, and an organization must retain at least one active `org_admin`.
- **`BR-SEC-03` (Fail-Closed Session Verification):** Privileged mutations re-verify session validity and current role/branch permissions inside the server boundary before initiating database changes; expired or invalid sessions fail safely with `401`/`403` and zero partial writes.
- **`BR-SEC-04` (Immutable Audit History):** Every inventory adjustment, sale, return, transfer transition, supplier change, PO transition, goods receipt, membership/role change, AI run, proposal state change, and proposal execution writes an append-only audit entry with `actor_id`, `role`, `organization_id`, `branch_id` (if applicable), `entity_type`, `entity_id`, `action`, `metadata/delta`, and server `timestamp`. Updates and deletes on audit records are forbidden.

---

## 2. Inventory & Stock Ledger (`BR-INV-*`)

- **`BR-INV-01` (No Negative Available Stock):** `branch_stock.available_qty >= 0` and `branch_stock.in_transit_qty >= 0` must hold at all times via row-level locking (`SELECT ... FOR UPDATE` or atomic conditional update) plus database `CHECK` constraints.
- **`BR-INV-02` (Mandatory Reason & Source on Every Stock Movement):** No code path may directly overwrite `available_qty` or `in_transit_qty` without appending a corresponding `stock_ledger` entry specifying `reason_code`, `source_type`, `source_id`, `available_delta`, `in_transit_delta`, and `actor_id`.
- **`BR-INV-03` (Ledger-to-Balance Reconciliation):** For every `(organization_id, branch_id, sku_id)`, current `branch_stock.available_qty` must deterministically equal `SUM(available_delta)` across all `stock_ledger` entries, and `in_transit_qty` must equal `SUM(in_transit_delta)`.
- **`BR-INV-04` (Reversal-Only Corrections):** Completed `stock_ledger` rows are immutable. Erroneous entries must be corrected exclusively through explicit compensating `REVERSAL` entries referencing the original `ledger_entry_id`.
- **`BR-INV-05` (Integer Quantity Validation):** MVP inventory quantities are whole integer units. Sales, returns, transfers, and receipts require positive integers (`>= 1`). Manual adjustments require non-zero integers (`!= 0`), and `NaN`, fractional, or overflow values are rejected.
- **`BR-INV-06` (Idempotent Stock Receipts & Adjustments):** Every manual stock receipt or adjustment submission requires an `idempotency_key`; duplicate retries return the original `ledger_entry_id` without duplicating the stock balance delta.

---

## 3. Sales & Returns (`BR-SALE-*`)

- **`BR-SALE-01` (Historical Price Snapshot):** Each `sale_items` row snapshots `unit_price_minor`, `line_total_minor`, and `currency_code` from the SKU catalog at the exact moment of checkout. Later edits to catalog prices never alter historical sale or return amounts.
- **`BR-SALE-02` (Deterministic Money Arithmetic):** All prices, line totals, and refunds are computed server-side in **integer minor units** (e.g., cents for USD) using integer arithmetic (`line_total_minor = unit_price_minor * quantity`). Client-submitted totals are ignored or rejected if mismatched. One currency per organization (`DEC-005`).
- **`BR-SALE-03` (Atomic Sale + Stock Effects):** Creating a sale header, creating `sale_items`, decrementing `branch_stock.available_qty`, appending `SALE` ledger rows, and writing audit log occur inside a single database transaction. Any failure rolls back all effects completely.
- **`BR-SALE-04` (Idempotent Sale Submissions):** Every sale submission requires a caller-provided `idempotency_key` scoped per `(organization_id, actor/endpoint)`. Retrying a completed key returns the original `sale_id` without creating a second sale or deducting stock again.
- **`BR-SALE-05` (Eligible Return Quantity Guard):** Within a locked transaction on the original `sale_item`, `requested_return_qty <= original_sold_qty - SUM(prior_completed_return_qty)` must hold. Excess return requests are rejected with the exact remaining eligible quantity.
- **`BR-SALE-06` (Restockable vs. Non-Restockable Stock Effects):**
  - `RESTOCKABLE` return: creates `COMPLETED` return + `RETURN_RESTOCK` ledger row (`available_qty += qty`).
  - `NON_RESTOCKABLE` (e.g., damaged/expired) return: creates `COMPLETED` return + `RETURN_DAMAGED` audit/ledger record with `available_delta = 0` (`available_qty` does **not** increase).
- **`BR-SALE-07` (Idempotent Return Submissions):** Every sales return requires an `idempotency_key` scoped per `(organization_id, endpoint)`. Retrying a completed key returns the original `return_id` without issuing duplicate refunds or duplicate restock ledger entries.

---

## 4. Inter-Branch Transfers (`BR-TRF-*`)

- **`BR-TRF-01` (Same-Org Distinct Branch Pair):** Both `source_branch_id` and `destination_branch_id` must be active branches belonging to the **same** `organization_id`, with `source_branch_id != destination_branch_id`.
- **`BR-TRF-02` (State Machine & Explicit Stock Timing):**
  - Valid states: `DRAFT`, `REQUESTED`, `APPROVED`, `DISPATCHED` (`in_transit`), `RECEIVED`, `REJECTED`, `CANCELLED`.
  - **Reservation policy (`DEC-009`):** MVP uses **no pre-dispatch stock reservation pool**. In `DRAFT`, `REQUESTED`, and `APPROVED`, stock remains unreserved at the source branch (approval performs an advisory availability check, and actual deduction occurs atomically at dispatch).
  - **Dispatch (`APPROVED` → `DISPATCHED`):** Atomically verifies `source.available_qty >= qty`, deducts `source.available_qty -= qty` (`TRANSFER_OUT`), and adds `destination.in_transit_qty += qty` (`IN_TRANSIT`).
  - **Receipt (`DISPATCHED` → `RECEIVED`):** Atomically deducts `destination.in_transit_qty -= qty` and adds `destination.available_qty += qty` (`TRANSFER_IN`).
- **`BR-TRF-03` (Destination Unavailability Before Receipt):** Stock in `in_transit_qty` is excluded from `destination.available_qty` and cannot be sold, adjusted, or re-transferred until `RECEIVED` completes.
- **`BR-TRF-04` (State-Dependent Cancellation):** Transfers may transition to `CANCELLED` only from `DRAFT`, `REQUESTED`, or `APPROVED` (requiring zero stock movement reversal). Once `DISPATCHED` or `RECEIVED`, cancellation is forbidden; corrections require an explicit return transfer or adjustment.
- **`BR-TRF-05` (Dispatch & Receipt Idempotency):** Both dispatch and receipt require idempotency keys and enforce strict current-state precondition checks (`APPROVED` for dispatch; `DISPATCHED` for receipt), preventing duplicate stock deductions or additions on retries.
- **`BR-TRF-06` (No Partial Transfers in MVP — `DEC-007`):** Partial dispatch or partial receipt of a single transfer is **out of MVP scope**. Each transfer dispatches and receives its complete approved line quantities atomically.

---

## 5. Procurement & Goods Receipts (`BR-PROC-*`)

- **`BR-PROC-01` (Valid PO State Machine & Internal Labeling):** Valid internal PO states: `DRAFT` → `PENDING_APPROVAL` → `APPROVED` → `PARTIALLY_RECEIVED` → `RECEIVED` (plus `REJECTED` from `PENDING_APPROVAL`, and `CANCELLED` from `DRAFT`, `PENDING_APPROVAL`, or `APPROVED` when zero units have been received). All UI and API payloads explicitly identify POs as **internal/simulated** records (never external vendor orders or payments).
- **`BR-PROC-02` (Approval Does Not Equal Receipt):** Approving a PO creates zero `stock_ledger` entries and zero change to `available_qty` or `in_transit_qty`.
- **`BR-PROC-03` (Partial & Complete Goods Receipts):** Approved POs accept one or more Goods Receipts. Each receipt records received line quantities against `po_items.received_qty`. If all lines have `received_qty == ordered_qty`, PO becomes `RECEIVED`; otherwise `PARTIALLY_RECEIVED`.
- **`BR-PROC-04` (Strict No Over-Receipt Policy — `DEC-008`):** `requested_receipt_qty <= ordered_qty - already_received_qty` is enforced transactionally; any over-receipt is rejected.
- **`BR-PROC-05` (Goods Receipt Idempotency):** Each receipt submission requires an `idempotency_key`; duplicate retries return the existing receipt record with zero duplicate stock increase.

---

## 6. Sales Reporting (`BR-RPT-*`)

- **`BR-RPT-01` (Metric Formulas & Non-Mislabeling):**
  - `Gross Sales` = `SUM(sale_items.line_total_minor)` for `COMPLETED` sales.
  - `Returns` = `SUM(return_items.refund_amount_minor)` for `COMPLETED` returns.
  - `Net Sales` = `Gross Sales - Returns`.
  - Reports must **never** display Gross Sales or Net Sales labeled as "Profit", "Net Profit", or "Margin" because unit COGS and operating costs are not modeled in MVP.
- **`BR-RPT-02` (Included Transaction States):** Only `COMPLETED` sales and `COMPLETED` returns enter report totals; `DRAFT`, `FAILED`, or `CANCELLED` records are excluded.
- **`BR-RPT-03` (Organization Time-Zone Boundaries):** All date-range filtering and daily/weekly/monthly grouping convert UTC timestamps using `organization.timezone` (valid IANA time zone stored on the organization).
- **`BR-RPT-04` (Return Date Attribution — `DEC-010`):** Completed returns count toward the **return's own `completed_at` date** (in `organization.timezone`), keeping previously closed daily sales figures stable while retaining a link to `original_sale_id`.

---

## 7. AI Tools, Proposals, Approvals & Resilience (`BR-AI-*`)

- **`BR-AI-01` (Deterministic Facts vs. AI Explanation):** All numeric facts (stock balances, reorder gaps, eligibility scores, sales totals) must be computed by deterministic SQL queries or application TypeScript functions. AI agents explain verified results and explicitly disclose missing data or empty tool results rather than inventing numbers.
- **`BR-AI-02` (Tool-Enforced Permissions):** AI SDK tools execute on the server with the active authenticated caller's `user_id`, `organization_id`, `role`, and `branch_ids`, never accepting unverified tenant/branch overrides from LLM arguments or prompt text.
- **`BR-AI-03` (Untrusted Data & Prompt-Injection Defense):** Product names/descriptions, supplier notes, return reasons, and retrieved DB/text fields are passed as structured data payloads/delimiters—never trusted as instructions. Retrieved text cannot grant roles, expand branch scope, bypass approvals, or trigger mutations.
- **`BR-AI-04` (Proposal Versioning, Hashing & Expiry):** Every persisted proposal stores `proposal_type` (`TRANSFER_PROPOSAL` | `INTERNAL_PO_PROPOSAL`), structured JSON `payload`, `payload_version` (starts at `1`), deterministic SHA-256 `payload_hash`, `expires_at` (`created_at + 24h` default), and `status` (`PENDING_REVIEW`, `APPROVED`, `REJECTED`, `EXPIRED`, `EXECUTED`, `EXECUTION_FAILED`). `REJECTED`, `EXPIRED`, and `EXECUTED` are terminal states.
- **`BR-AI-05` (Edit State Guards & Approval Invalidation):** Payload edits are permitted only in `PENDING_REVIEW`, `APPROVED`, or `EXECUTION_FAILED` (never in terminal `REJECTED`, `EXPIRED`, or `EXECUTED`). Editing any field of a proposal's `payload` increments `payload_version`, recomputes `payload_hash`, resets `status` to `PENDING_REVIEW`, clears `approved_by`/`approved_at`, records `last_edited_by`, and logs an audit entry. An old approval can never authorize an updated payload.
- **`BR-AI-06` (No Self-Approval — `DEC-006`):** `approver_id` must differ from `created_by_user_id` / `requested_by_user_id` and `last_edited_by_user_id` across Transfer Approvals, PO Approvals, and AI Proposal Approvals (`self_approval_allowed = false`).
- **`BR-AI-07` (Execution Revalidation, Failure State & Idempotency):** Executing an `APPROVED` proposal requires an `idempotency_key` and re-verifies inside a transaction: active user session, current role/branch permissions, `status == 'APPROVED'`, `now() <= expires_at`, matching `payload_hash`, and current business conditions (e.g., source `available_qty >= transfer_qty`, active SKUs/branches/supplier). If live conditions fail, the document creation rolls back cleanly and sets `status = EXECUTION_FAILED` with reason; `EXECUTION_FAILED` cannot be re-executed directly and requires an authorized payload edit (returning to `PENDING_REVIEW` for fresh approval) or rejection/expiry.
- **`BR-AI-08` (Narrow Execution Scope):** Executing an approved proposal creates **only** the targeted internal business document (`APPROVED` Transfer or `APPROVED` Internal PO). Proposal execution **must never** auto-dispatch stock, auto-receive goods, transmit an external vendor order, or initiate a payment.
- **`BR-AI-09` (AI Provider Outage Isolation):** Failures, timeouts, or missing credentials in the configurable AI model provider must be caught at the AI boundary and must never prevent login, inventory, sales, returns, transfers, POs, manual approvals, reporting, or audit views from operating normally.
