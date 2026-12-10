# Project Brief — EnterprisePilot

**Related:** [README](../README.md) | [ROADMAP](ROADMAP.md) | [DECISIONS](DECISIONS.md)

## 1. Problem Statement

Multi-branch retail and distribution organizations face operational blind spots across locations:

- Stock imbalances (overstock in one branch while another stocks out).
- Reactive procurement without consolidated cross-branch demand and supplier lead-time context.
- Unreconciled sales, returns, and inter-branch transfer adjustments.
- Lack of auditable decision trails when AI recommendations are used in operational workflows.

EnterprisePilot addresses these gaps with a multi-tenant web application combining deterministic ledger-backed operations with four bounded AI agents whose proposals require explicit human approval and server-enforced execution.

## 2. Target Users & Roles

Initial RBAC design covers five organization-scoped roles:

1. **Organization Admin:** Full organization configuration, branch and membership management, approvals, and full operational/reporting visibility across branches within their organization.
2. **Branch Manager:** Branch-level inventory, sales/returns oversight, inter-branch transfer requests/approvals (per policy), and branch operational controls.
3. **Procurement Manager:** Supplier management, purchase order creation/receiving workflows, reorder analysis, and procurement proposal approvals.
4. **Sales Staff:** Point-of-sale / order entry, sales returns processing, and branch stock lookup within assigned operational boundaries.
5. **Read-Only Analyst:** Read-only access to cross-branch sales reporting, inventory analytics, and audit/agent activity views without mutation privileges.

## 3. Proposed Scope (Initial)

- **Tenancy & Access-Isolation Test Setup:**
  - A primary **demonstration organization** with **three branches**.
  - A **second test organization** dedicated to verifying multi-tenant access isolation (server-side and database RLS policies).
  - **Synthetic demonstration data** only.
  - **One currency per organization**.
- **Core Operational Modules:**
  - Inventory management and deterministic stock ledger.
  - Sales and returns.
  - Inter-branch stock transfers.
  - Suppliers, purchase orders, and goods receipts.
  - Sales reporting and cross-branch comparisons.
  - Persistent proposals, approvals workflow, daily review workflow, and agent activity audit log.
- **Four Bounded Application AI Agents** (Vercel AI SDK with a configurable model provider; agents may initially share one model):
  1. **Inventory Agent:** Analyzes stock levels, anomalies, low-stock risks, and transfer/adjustment proposals.
  2. **Procurement Agent:** Analyzes reorder needs, supplier options, and draft purchase order proposals.
  3. **Sales Intelligence Agent:** Summarizes sales trends, return patterns, and branch performance comparisons.
  4. **Coordinator Agent:** Synthesizes cross-domain findings into prioritized, actionable review proposals.

## 4. Explicit Exclusions (Initial Release)

- Multi-currency conversion or multi-ledger FX accounting within a single organization.
- Production customer PII, live payment gateway settlement, physical POS/barcode hardware drivers, or live third-party ERP integrations (synthetic data and explicitly labeled simulations/mocks only).
- Autonomous AI execution of stock changes, financial transactions, or purchase orders without server-verified human approval.
- Native mobile apps (web-first responsive interface via Next.js App Router).

## 5. Assumptions & Constraints

- **USB Development Workspace:** Development files live on an external USB drive (`/run/media/irfan/0ADF-7DAE/EnterprisePilot`). Continuity must be maintained strictly via repository files (`AGENTS.md`, `docs/PROJECT_STATUS.md`, `docs/HANDOFF.md`) so coding models can be switched seamlessly without losing context.
- **Model Independence:** Changing the developer's coding assistant model must never alter EnterprisePilot's configured runtime AI provider.
- **Deterministic Business Logic:** All money calculations and stock quantity changes must be deterministic, transactional, and idempotent.
- **Untrusted Inputs:** Retrieved database text, user inputs, and model/tool outputs are treated as untrusted data and validated at boundaries.
