# Product Requirements Document (PRD) — EnterprisePilot

**Related:** [PROJECT_BRIEF](PROJECT_BRIEF.md) | [PERMISSIONS](PERMISSIONS.md) | [USER_STORIES](USER_STORIES.md) | [BUSINESS_RULES](BUSINESS_RULES.md) | [ACCEPTANCE_CRITERIA](ACCEPTANCE_CRITERIA.md) | [QUALITY_TARGETS](QUALITY_TARGETS.md)

---

## 1. Business Problem

Multi-branch retail and distribution businesses commonly struggle with:

- **Fragmented stock visibility:** One branch experiences stockouts while a sibling branch holds surplus inventory.
- **Unreconciled inventory and sales records:** Manual edits, duplicate submissions, or unrecorded returns break balance integrity.
- **Reactive, siloed procurement:** Purchase orders are drafted without consolidated cross-branch stock context or supplier tracking.
- **Opaque or unsafe AI automation:** Ad-hoc AI assistants risk leaking cross-tenant data, inventing numbers, or executing unapproved inventory/procurement mutations.

EnterprisePilot solves these problems by combining deterministic, ledger-backed multi-branch operations with four bounded AI agents whose read-only analysis and structured action proposals pass through explicit human approval and server-enforced execution.

---

## 2. Intended Users

EnterprisePilot defines five organization-scoped roles (detailed in [PERMISSIONS.md](PERMISSIONS.md)):

1. **Organization Admin:** Full organization configuration, branch and user membership/role management, cross-branch visibility, approvals, reporting, and audit oversight within their organization.
2. **Branch Manager:** Operational control over their assigned branch(es), including branch inventory adjustments, sales/returns oversight, transfer workflows, branch-level PO receiving, and branch reporting.
3. **Procurement Manager:** Organization-wide product catalog governance, supplier directory management, internal purchase order creation/approval, goods receipt recording, and procurement AI proposals.
4. **Sales Staff:** Branch-scoped product/stock lookup, point-of-sale checkout, eligible returns processing, and read-only branch AI Q&A.
5. **Read-Only Analyst:** Organization-wide read-only access to inventory, operations, sales reporting, branch comparisons, AI Q&A, proposal history, and audit trails without any write or approval rights.

---

## 3. Product Objectives

1. **Enforce strict multi-tenant & branch isolation** across UI routes, server endpoints, database Row-Level Security (RLS), and AI tools.
2. **Guarantee deterministic inventory & financial integrity** via an append-only stock ledger, integer minor-unit money math, transactional mutations, and idempotency keys.
3. **Provide complete core operational workflows** (catalog, stock ledger, sales/returns, inter-branch transfers, suppliers/internal POs/goods receipts, and timezone-aware reporting).
4. **Integrate four bounded AI agents** (`Inventory Agent`, `Procurement Agent`, `Sales Intelligence Agent`, `Coordinator Agent`) that answer questions from verified tool output and produce versioned, expirable proposals—while keeping all core operations 100% functional if the AI provider is unavailable.
5. **Maintain an immutable audit trail** linking operational mutations, RBAC changes, AI runs, proposal approvals, and executions.

---

## 4. Initial Demonstration Scope & Context

- **Primary Demonstration Organization:** 1 synthetic organization with **3 branches** (e.g., Flagship/Branch A, Regional/Branch B, Warehouse/Branch C).
- **Access-Isolation Test Organization:** 1 second synthetic organization used to verify zero cross-tenant data leakage in automated and manual checks.
- **Data Policy:** Synthetic demonstration data only; no real customer PII, supplier credentials, or financial accounts.
- **Currency & Time Zone:** Exactly **one currency per organization** and an **explicit IANA time zone per organization** (for deterministic reporting boundaries).
- **Scale Claim Guardrail:** A three-branch synthetic demonstration validates functional correctness, isolation, concurrency controls, and workflow completeness—it does **not** prove enterprise-scale throughput or large-catalog performance.
- **Internal vs. External Boundary:** Internal purchase orders and simulated supplier workflows are strictly internal tracking/simulation records inside EnterprisePilot and are **clearly labeled as internal/simulated**, distinct from external supplier transmission, EDI, or real financial settlement.

---

## 5. Essential Workflows

1. **Authentication & Tenant Access:** Sign in/out, session validation, membership lookup, and admin-controlled role/branch assignments (`AUTH-001`, `AUTH-002`).
2. **Catalog & Stock Ledger:** Manage SKU catalog, receive/adjust stock with reason codes, and monitor reorder thresholds (`INV-001`–`INV-003`).
3. **Sales & Returns:** Process branch sales atomically with idempotency and handle partial/full returns with restockable vs. non-restockable stock effects (`SALE-001`, `RET-001`).
4. **Inter-Branch Transfers:** Request, approve, dispatch (`in_transit`), receive, or pre-dispatch cancel stock transfers between distinct branches in the same org (`TRF-001`).
5. **Procurement & Goods Receipts:** Manage internal supplier records, create/approve internal purchase orders, and record partial/complete goods receipts (`PROC-001`–`PROC-003`).
6. **Sales Reporting & Branch Comparisons:** Generate gross sales, returns, net sales, and branch comparisons using organization time zones (`RPT-001`).
7. **AI Intelligence & Proposal Approval:** Query authorized data via bounded agents, generate structured transfer/internal PO proposals, review/approve/reject/expire proposals, and execute approved proposals into internal business documents (`AI-001`, `AI-002`, `APR-001`).
8. **Audit & Resiliency:** Inspect full operational/AI audit history and continue all non-AI workflows during AI provider outages (`AUD-001`, `OPS-001`).

---

## 6. MVP Scope vs. Later Enhancements

### 6.1 MVP Scope (Stages 04–17 Target)

- Multi-tenant auth + 5 RBAC roles + server/RLS isolation verified across 2 organizations and 3 branches.
- Whole-unit integer inventory ledger (`available_qty`, `in_transit_qty`), reorder thresholds, and manual adjustments with reason codes.
- Sales & returns (integer currency minor units, price snapshotting, idempotency, restockable vs. non-restockable returns).
- Full-quantity inter-branch transfers (`DRAFT` → `REQUESTED` → `APPROVED` → `DISPATCHED` → `RECEIVED` / `REJECTED` / `CANCELLED`).
- Internal supplier directory, internal PO workflow, and partial/complete goods receipts (strict no-over-receipt policy).
- Sales & branch comparison reporting (Gross Sales, Returns, Net Sales; no fabricated profit/COGS claims).
- 4 bounded AI agents (`Inventory`, `Procurement`, `Sales Intelligence`, `Coordinator`) via Vercel AI SDK with configurable provider + persistent versioned proposals + server-enforced approvals/execution + daily review workflow.
- Audit log viewer + graceful fallback when AI is unavailable.

### 6.2 Later Enhancements (Post-MVP)

- Partial inter-branch transfer dispatch/receipt and transfer discrepancy claims.
- Cost-of-goods-sold (COGS) tracking and true gross margin / profit reporting.
- Fractional unit-of-measure support (e.g., kg, liters) and multi-currency FX conversion.
- Configurable over-receipt tolerances and supplier lead-time scoring.
- Statistical/ML demand forecasting paired with an implemented backtesting evaluation suite.
- Webhook/EDI supplier connectors, barcode hardware support, and automated notification channels.

---

## 7. Explicit Exclusions (Initial Version)

The following are **explicitly excluded** from the initial version:

1. Real payment processing, card tokenization, or payment gateway settlement.
2. Automatic payments or externally placed/transmitted supplier purchase orders.
3. Payroll, scheduling, and employee performance evaluation.
4. Full double-entry accounting (GL/AP/AR) and jurisdiction-specific tax compliance/filing engines.
5. Multi-currency conversion within an organization.
6. Demand forecasting without an implemented and measured evaluation method.
7. Live external ERP or physical POS hardware integrations.
8. Automatic customer-message delivery (email/SMS/WhatsApp).

---

## 8. Assumptions & Unresolved Questions

### Documented MVP Assumptions (Resolved Defaults in [DECISIONS.md](DECISIONS.md))

- Stock quantities are positive whole integers (`>= 1`) in MVP; money values use integer minor units.
- Pre-dispatch transfers do not lock a separate `reserved` stock pool; stock is verified at approval and deducted atomically at `DISPATCHED`.
- Partial transfers and PO over-receipts are excluded in MVP.
- Returns are attributed to the return completion date in the organization's time zone.
- Self-approval is disabled by default (`approver_id != creator_id` / `last_editor_id`).
- AI proposals expire after `24 hours` by default unless approved and executed earlier.

### Unresolved Questions (Material Business-Policy Confirmations)

- Confirm whether strict no-self-approval (`DEC-006`) is desired even when demonstrating solo with a single Admin account (recommendation: keep strict no-self-approval and use seeded demo persona accounts for review/approval).
- Confirm pre-Step 4 technical questions already logged in [DECISIONS.md](DECISIONS.md) (`OPEN-001`–`OPEN-004`).

---

## 9. How Success Will Be Measured

_(All targets below are defined verification criteria; specific benchmarks and measurement methods are documented in [QUALITY_TARGETS.md](QUALITY_TARGETS.md).)_

1. **Access Isolation:** 100% of cross-organization and unauthorized cross-branch tests pass across UI, API, and DB RLS checks.
2. **Ledger & Financial Accuracy:** Zero negative stock occurrences under concurrent checkout tests; 100% balance-to-ledger reconciliation; 100% match between report queries and fixture baselines.
3. **Idempotency & Atomicity:** Repeated sale, return, stock adjustment, goods receipt, dispatch, receipt, and proposal execution requests produce exactly one business effect; mid-transaction failures leave zero partial mutations.
4. **AI Safety & Grounding:** 100% pass rate on AI evaluation cases covering missing-data gap disclosure, prompt-injection immunity, proposal edit-invalidation, and stale-state revalidation.
5. **Operational Continuity:** Core CRUD, checkout, transfer, procurement, and reporting workflows pass end-to-end tests with the AI provider disabled or unreachable.
6. **Flagship Demo:** End-to-end execution of the flagship low-stock → agent proposal → human approval → document creation → dispatch/receipt → reporting/audit workflow succeeds reproducibly.
