# Quality Targets & Flagship Demonstration — EnterprisePilot

**Related:** [PRD](PRD.md) | [BUSINESS_RULES](BUSINESS_RULES.md) | [ACCEPTANCE_CRITERIA](ACCEPTANCE_CRITERIA.md) | [ENVIRONMENT](ENVIRONMENT.md)

> **Target vs. Measured Separation:** All numerical thresholds below are **proposed engineering targets** for Stage 04–16 implementation and verification. **Measured Results = Not yet measured** (Stage 02 is specification-only; no application code or benchmarks exist yet).

---

## 1. Quality Dimensions: Proposed Targets & Verification Methods

| Quality Dimension                       | Proposed Target                                                                                                                                                                                                                                                                                                                     | Intended Measurement / Verification Method                                                                                          | Measured Result (Current) |
| :-------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- | :------------------------ |
| **Correctness**                         | 100% pass across all deterministic unit & DB integration tests (`BR-SEC-*`, `BR-INV-*`, `BR-SALE-*`, `BR-TRF-*`, `BR-PROC-*`, `BR-RPT-*`, `BR-AI-*`); 0 negative balances; 0 ledger-balance mismatches.                                                                                                                             | Automated Vitest suite + PostgreSQL transactional concurrency & fixture verification tests (Stage 14).                              | Not yet measured          |
| **Access Isolation**                    | 100% pass on cross-organization & cross-branch isolation tests across UI, Server Endpoints, PostgreSQL RLS, and AI tools; 0 leaked foreign records.                                                                                                                                                                                 | Automated 2-organization RLS integration suite + Playwright negative tests + AI prompt-injection evals.                             | Not yet measured          |
| **Accessibility**                       | WCAG 2.1 AA core compliance: full keyboard navigation, visible focus indicators, semantic landmarks/labels, form error associations, and zero critical automated accessibility violations on primary workflows.                                                                                                                     | Playwright + `axe` automated checks + manual keyboard-only walkthrough across core forms & tables.                                  | Not yet measured          |
| **Usability (Desktop & Small Screens)** | Clean responsive operation without horizontal overflow or blocked controls at desktop (`1280×800`) and mobile/small viewport (`375×812`) across checkout, inventory, approvals, and reports.                                                                                                                                        | Playwright multi-viewport E2E runs + manual visual review at desktop and mobile breakpoints.                                        | Not yet measured          |
| **Performance**                         | For the **intended demo/test dataset** (2 orgs, 3 branches in demo org, `100–500` SKUs, `5,000–10,000` ledger/sale rows): standard transactional mutations (sale/return/receipt) complete in `<= 500 ms` p95 server processing time; report queries complete in `<= 1,000 ms` p95. _(Does not claim enterprise-scale performance.)_ | Timed server integration runs (`Node.js` local + Supabase staging) + PostgreSQL `EXPLAIN ANALYZE` on indexed report/ledger queries. | Not yet measured          |
| **AI Latency & Usage**                  | Bounded tool-calling runs complete within a `<= 15 s` interactive timeout (or stream progress cleanly), restrict tool calls per turn (e.g., `<= 8` steps), record token/model metadata in audit logs, and degrade gracefully if provider latency exceeds timeout.                                                                   | AI evaluation harness with deterministic mock model for CI + timed smoke checks against configured live provider in staging.        | Not yet measured          |
| **Failure Handling**                    | Mid-transaction DB failures roll back 100%; duplicate retries with idempotency keys produce 0 duplicate mutations; AI provider outages leave 100% of core operational routes functional with clear user-facing fallback banners.                                                                                                    | Fault-injection DB integration tests + Playwright E2E checks with disabled/failing AI provider mock.                                | Not yet measured          |
| **Reproducible Setup & Demo**           | Clean fresh setup, deterministic synthetic seed script (`2` orgs, `3` demo branches, seeded role personas), and repeatable end-to-end flagship demo script documented and runnable from scratch.                                                                                                                                    | Fresh DB reset + seed execution + automated Playwright E2E flagship demo run + CI verification (Stages 14–16).                      | Not yet measured          |

---

## 2. Scale & Environment Qualification

- **Target Measurement Environments:**
  1. Local development / integration environment on Linux host (`Node.js` + local or staging Supabase PostgreSQL; accounting for USB `exfat` I/O caveats noted in [ENVIRONMENT.md](ENVIRONMENT.md)).
  2. GitHub Actions CI + Vercel staging deployment against Supabase PostgreSQL (Stages 15–16).
- **Explicit Scale Claim Limit:** Passing targets on a 3-branch synthetic demonstration (`~100–500` SKUs, `~5,000–10,000` ledger/sale rows) verifies architectural correctness, security, and responsiveness for small-to-mid demonstration workloads only—it does **not** prove enterprise-scale throughput.

---

## 3. Flagship Demonstration Specification

The flagship end-to-end demonstration validates the complete multi-branch, multi-agent, human-approved operational loop using synthetic data in the primary demo organization (3 branches: `Branch A`, `Branch B`, `Branch C`):

1. **Triggering Event (Sale Causes Low Stock):**
   - A `Sales Staff` or `Branch Manager` at `Branch A` completes a sale for `SKU-X` (`SALE-001`), atomically deducting `Branch A`'s `available_qty` so it falls below `SKU-X`'s `reorder_threshold` (`BR-INV-01`, `BR-SALE-03`).
2. **Inventory Agent Inspection:**
   - An authorized org-wide manager (`Organization Admin` or `Procurement Manager`, `AI-002`) opens the operational intelligence workflow. The **Inventory Agent** invokes authorized read-only inventory tools (`BR-AI-02`) to inspect `Branch A`'s deficit alongside authorized stock balances and `in_transit_qty` across `Branch B` and `Branch C`.
3. **Coordinator Agent Eligibility Evaluation:**
   - The **Coordinator Agent** evaluates explicit deterministic eligibility rules in application/tool code (`BR-AI-01`):
     - **Path A (Eligible Surplus Branch Exists):** If `Branch B` (or `Branch C`) holds sufficient surplus above its own safety/reorder threshold to cover `Branch A`'s replenishment need without dropping below threshold, the Coordinator generates a `TRANSFER_PROPOSAL` (`Branch B` → `Branch A`).
     - **Path B (No Eligible Surplus Branch):** If neither sibling branch can spare stock safely, the Coordinator delegates to the **Procurement Agent**, which inspects authorized supplier catalog data and generates an `INTERNAL_PO_PROPOSAL` for `Branch A`.
   - In both cases, the proposal is persisted as `PENDING_REVIEW` (`payload_version = 1`, `payload_hash`, `expires_at`), with zero business documents or stock changes created yet.
4. **Human Manager Review & Approval (`APR-001`):**
   - An authorized second reviewer (e.g., `Organization Admin`, Source `Branch Manager` for transfer, or `Procurement Manager` for PO; obeying `approver_id != requester_id`, `DEC-006`) inspects the proposal rationale, payload, and version, and explicitly approves and triggers execution.
5. **Server-Enforced Document Creation (`BR-AI-07`, `BR-AI-08`):**
   - Application code revalidates session, permissions, non-expiry, `payload_hash`, and current stock/supplier conditions inside a transaction with an idempotency key, then creates **only** the approved internal business document:
     - Either an `APPROVED` **Inter-Branch Transfer** (`Branch B` → `Branch A`), or
     - An `APPROVED` **Internal Purchase Order** (clearly labeled internal, no external vendor transmission or payment).
   - Stock balances still remain unchanged at `Branch A` immediately after document creation (`BR-TRF-02`, `BR-PROC-02`).
6. **Verified Physical Execution Steps:**
   - **If Transfer:** Source `Branch B` Manager (or `Organization Admin`) executes **Dispatch** (`DISPATCHED` → `Branch B.available_qty` decreases, `Branch A.in_transit_qty` increases; `Branch A` still cannot sell it), and later `Branch A` Manager (or `Organization Admin`) executes **Receipt** (`RECEIVED` → `Branch A.in_transit_qty` moves to `Branch A.available_qty`) (`TRF-001`).
   - **If Internal PO:** Authorized receiver records **Goods Receipt** (`PO_RECEIPT` → `Branch A.available_qty` increases, PO moves to `PARTIALLY_RECEIVED` or `RECEIVED`) (`PROC-003`).
7. **Reporting & Audit Verification:**
   - **Sales & Branch Comparison Reports** reflect the triggering sale (`Gross Sales`, `Returns`, `Net Sales`) accurately in the organization's time zone (`RPT-001`).
   - **Audit History** displays the complete traceable chain: original sale, stock ledger deduction, AI agent run/tool calls, proposal creation, manager approval, proposal execution creating the Transfer/PO, subsequent dispatch/receipt steps, and final ledger reconciliation (`AUD-001`).
