# PostgreSQL Database Design — EnterprisePilot

**Related:** [ARCHITECTURE](ARCHITECTURE.md) | [SECURITY_DESIGN](SECURITY_DESIGN.md) | [BUSINESS_RULES](BUSINESS_RULES.md) | [WORKFLOWS](WORKFLOWS.md) | [DECISIONS](DECISIONS.md)

_(Specification only — no SQL migration files have been created or executed at Stage 03.)_

---

## 1. Cross-Cutting Database Conventions

- **Primary Keys:** `uuid` (`DEFAULT gen_random_uuid()`).
- **Timestamps:** All stored in `timestamptz` (UTC). Reporting queries project UTC timestamps into `organizations.timezone` (valid IANA time zone string, e.g., `'America/New_York'`).
- **Tenant-Safe Composite Foreign Keys:** Every tenant-owned parent table exposes `UNIQUE (organization_id, id)`. Child and cross-reference tables (such as `member_branch_assignments`, `branch_stock`, `sale_items`, `transfers`, `purchase_orders`, `proposal_executions`) reference `(organization_id, <parent_id>)` so cross-organization links are **impossible at the database constraint level**, even under privileged callers.
- **Monetary Representation & Overflow Guard (`DEC-011`):**
  - Stored as `bigint` minor units (`unit_price_minor`, `line_total_minor`, `total_minor`, `unit_cost_minor`, `refund_amount_minor`).
  - Every money column carries `CHECK (col >= 0 AND col <= 9007199254740991)` (`Number.MAX_SAFE_INTEGER = 2^53 - 1`) to prevent PostgreSQL `bigint` values from overflowing IEEE-754 safe integer serialization in TypeScript/JSON.
  - `organizations.currency_code` (`char(3)`) + `organizations.currency_minor_units` (`smallint CHECK (currency_minor_units BETWEEN 0 AND 4)`) avoid assuming every currency has 2 decimal places (supporting `0` e.g. JPY, `2` e.g. USD, `3` e.g. BHD/KWD, `4` e.g. UYW).
- **Stock Balances as Ledger Projections:**
  - `branch_stock` (`available_qty`, `in_transit_qty`) is a **stored projection** of the append-only `stock_ledger` table.
  - `branch_stock` and `stock_ledger` are **always updated together inside the same PostgreSQL RPC transaction** (`fn_*`), never via separate API requests.
  - Periodic/test reconciliation asserts `branch_stock.available_qty = SUM(stock_ledger.available_delta)` and `branch_stock.in_transit_qty = SUM(stock_ledger.in_transit_delta)` per `(organization_id, branch_id, product_id)`.
- **Consistent Deadlock-Free Lock Ordering:**
  - Every multi-item transactional RPC (`fn_record_sale`, `fn_record_return`, `fn_dispatch_transfer`, `fn_receive_transfer`, `fn_record_goods_receipt`, `fn_record_stock_adjustment`) sorts locked rows deterministically in ascending UUID order (`ORDER BY branch_id ASC, product_id ASC` on `branch_stock`; `ORDER BY id ASC` on `sale_items` / `purchase_order_items`) before calling `SELECT ... FOR UPDATE`.
- **Product & Supplier Archival (No Destructive Historical Deletion):**
  - `products` and `suppliers` have `is_active` and `archived_at` columns and are referenced via `ON DELETE RESTRICT` from historical ledger, sale, transfer, and PO tables—never hard-deleted once referenced.
- **Audit Immutability Scope (Precise Guarantee):**
  - `audit_logs`, `stock_ledger`, `proposal_versions`, `proposal_approvals`, `proposal_executions`, `agent_runs`, and `agent_steps` revoke `UPDATE` and `DELETE` from `anon` and `authenticated` roles and include defensive `BEFORE UPDATE OR DELETE` triggers.
  - **Honest Operator Boundary:** Application roles (`anon`, `authenticated`) cannot rewrite history, **however**, privileged PostgreSQL superusers or database operators (capable of altering triggers or bypassing RLS) operate outside database-role enforcement. EnterprisePilot does **not** claim hardware or cryptographic tamper-proof storage.

---

## 2. Entity Relationship Diagram

```mermaid
erDiagram
    organizations ||--o{ branches : owns
    organizations ||--o{ organization_memberships : has
    user_profiles ||--|| organization_memberships : holds_mvp_single
    organization_memberships ||--o{ member_branch_assignments : scoped_to
    branches ||--o{ member_branch_assignments : grants

    organizations ||--o{ products : defines
    branches ||--o{ branch_stock : tracks
    products ||--o{ branch_stock : stocked_at
    branches ||--o{ stock_ledger : records
    products ||--o{ stock_ledger : moves

    organizations ||--o{ suppliers : manages
    suppliers ||--o{ supplier_products : supplies
    products ||--o{ supplier_products : sourced_via

    branches ||--o{ sales : completes
    sales ||--o{ sale_items : contains
    sales ||--o{ returns : refunded_by
    returns ||--o{ return_items : contains
    sale_items ||--o{ return_items : references

    branches ||--o{ transfers : source_or_dest
    transfers ||--o{ transfer_items : contains

    suppliers ||--o{ purchase_orders : issued_to
    branches ||--o{ purchase_orders : delivers_to
    purchase_orders ||--o{ purchase_order_items : contains
    purchase_orders ||--o{ goods_receipts : fulfilled_by
    goods_receipts ||--o{ goods_receipt_items : receives
    purchase_order_items ||--o{ goods_receipt_items : tracks

    organizations ||--o{ agent_runs : logs
    agent_runs ||--o{ agent_steps : contains
    agent_runs ||--o{ proposals : may_generate
    proposals ||--o{ proposal_versions : snapshots
    proposals ||--o{ proposal_approvals : records
    proposals ||--o{ proposal_executions : executes_into
    proposals ||--o| transfers : creates_optional
    proposals ||--o| purchase_orders : creates_optional

    organizations ||--o{ idempotency_keys : deduplicates
    organizations ||--o{ audit_logs : audits
```

---

## 3. Complete Table Specifications

### 3.1 Tenancy & Identity

#### `organizations`

- **Purpose:** Top-level tenant boundary with single currency and explicit reporting time zone (`DEC-005`, `DEC-010`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `name text NOT NULL`
  - `slug text NOT NULL UNIQUE`
  - `currency_code char(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$')`
  - `currency_minor_units smallint NOT NULL DEFAULT 2 CHECK (currency_minor_units BETWEEN 0 AND 4)`
  - `timezone text NOT NULL` _(validated IANA time zone name at write boundary & DB check against `pg_timezone_names`)_
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Scope & Retention:** Tenant root; updates restricted to own `org_admin`; never deleted while operational rows exist (`ON DELETE RESTRICT`).

#### `branches`

- **Purpose:** Physical operating locations inside an organization (3 branches in primary demo org).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `code text NOT NULL`
  - `name text NOT NULL`
  - `is_active boolean NOT NULL DEFAULT true`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:** `UNIQUE (organization_id, id)`, `UNIQUE (organization_id, code)`, `INDEX idx_branches_org_active (organization_id, is_active)`.
- **Retention:** Deactivated via `is_active = false`; never hard-deleted once referenced.

#### `user_profiles`

- **Purpose:** Application-level user identity mirroring `auth.users(id)` without duplicating credentials.
- **Columns:**
  - `id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`
  - `email text NOT NULL`
  - `full_name text NOT NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Indexes:** `INDEX idx_user_profiles_email (email)`.

#### `organization_memberships`

- **Purpose:** Authoritative tenant binding and RBAC role assignment (MVP enforces 1 org membership per user account via `UNIQUE (user_id)`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `user_id uuid NOT NULL REFERENCES user_profiles(id) ON DELETE CASCADE`
  - `role text NOT NULL CHECK (role IN ('org_admin','branch_manager','procurement_manager','sales_staff','read_only_analyst'))`
  - `is_active boolean NOT NULL DEFAULT true`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:** `UNIQUE (user_id)`, `UNIQUE (organization_id, id)`, `INDEX idx_memberships_org_role (organization_id, role, is_active)`.
- **Updates/Retention:** Managed exclusively via transactional `org_admin` RPC (`fn_manage_membership`), guaranteeing `>= 1` active `org_admin` remains per org.

#### `member_branch_assignments`

- **Purpose:** Explicit branch scope for `branch_manager` and `sales_staff` roles (tenant-locked composite FKs).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `membership_id uuid NOT NULL`
  - `branch_id uuid NOT NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Foreign Keys & Constraints:**
  - `FOREIGN KEY (organization_id, membership_id) REFERENCES organization_memberships(organization_id, id) ON DELETE CASCADE`
  - `FOREIGN KEY (organization_id, branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `UNIQUE (membership_id, branch_id)`
- **Indexes:** `INDEX idx_mba_branch (organization_id, branch_id, membership_id)`.

---

### 3.2 Catalog, Branch Balances & Append-Only Stock Ledger

#### `products`

- **Purpose:** Organization-wide SKU catalog, unit price, and default low-stock threshold.
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `sku text NOT NULL`
  - `name text NOT NULL`
  - `description text NULL` _(untrusted user/vendor text)_
  - `category text NULL`
  - `unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0 AND unit_price_minor <= 9007199254740991)`
  - `reorder_threshold integer NOT NULL DEFAULT 0 CHECK (reorder_threshold >= 0)`
  - `is_active boolean NOT NULL DEFAULT true`
  - `archived_at timestamptz NULL`
  - `version integer NOT NULL DEFAULT 1 CHECK (version >= 1)`
  - `created_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `updated_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:** `UNIQUE (organization_id, id)`, `UNIQUE (organization_id, sku)`, `INDEX idx_products_org_active (organization_id, is_active)`.
- **Retention & Concurrency:** Archived (`is_active = false, archived_at = now()`) rather than deleted; updates enforce optimistic locking via `version = expected_version`.

#### `branch_stock`

- **Purpose:** Materialized current stock projection per branch and SKU (`available_qty`, `in_transit_qty`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `branch_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `available_qty integer NOT NULL DEFAULT 0 CHECK (available_qty >= 0)`
  - `in_transit_qty integer NOT NULL DEFAULT 0 CHECK (in_transit_qty >= 0)`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Foreign Keys & Constraints:**
  - `FOREIGN KEY (organization_id, branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE RESTRICT`
  - `UNIQUE (organization_id, branch_id, product_id)`
- **Indexes:** `INDEX idx_branch_stock_lookup (organization_id, branch_id, product_id)`, `INDEX idx_branch_stock_low (organization_id, branch_id, available_qty)`.
- **Updates:** Exclusively updated inside `SECURITY DEFINER` stock-ledger RPCs alongside `stock_ledger` inserts.

#### `stock_ledger`

- **Purpose:** Append-only history of every inventory movement; source of truth for balance reconciliation (`BR-INV-02`–`04`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `branch_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `available_delta integer NOT NULL`
  - `in_transit_delta integer NOT NULL`
  - `reason_code text NOT NULL CHECK (reason_code IN ('INITIAL_LOAD','CYCLE_COUNT','DAMAGE_WRITE_OFF','REVERSAL','SALE','RETURN_RESTOCK','RETURN_DAMAGED','TRANSFER_OUT','IN_TRANSIT','TRANSFER_IN','PO_RECEIPT'))`
  - `source_type text NOT NULL CHECK (source_type IN ('MANUAL_ADJUSTMENT','SALE','RETURN','TRANSFER','GOODS_RECEIPT','REVERSAL'))`
  - `source_id uuid NOT NULL`
  - `reverses_ledger_entry_id uuid NULL REFERENCES stock_ledger(id) ON DELETE RESTRICT`
  - `actor_id uuid NOT NULL REFERENCES user_profiles(id)`
  - `notes text NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE RESTRICT`
  - `CHECK (available_delta <> 0 OR in_transit_delta <> 0 OR reason_code = 'RETURN_DAMAGED')`
  - `INDEX idx_ledger_branch_product_time (organization_id, branch_id, product_id, created_at DESC)`
  - `INDEX idx_ledger_source (organization_id, source_type, source_id)`
- **Updates/Deletes:** Forbidden for all application roles (append-only; trigger enforces immutability).

---

### 3.3 Internal Suppliers & Supplier-Product Links

#### `suppliers`

- **Purpose:** Internal/simulated vendor directory (`is_internal_simulated = true`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `code text NOT NULL`
  - `name text NOT NULL`
  - `lead_time_days integer NOT NULL DEFAULT 1 CHECK (lead_time_days >= 0)`
  - `contact_notes text NULL` _(untrusted text)_
  - `is_internal_simulated boolean NOT NULL DEFAULT true CHECK (is_internal_simulated = true)`
  - `is_active boolean NOT NULL DEFAULT true`
  - `archived_at timestamptz NULL`
  - `created_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:** `UNIQUE (organization_id, id)`, `UNIQUE (organization_id, code)`.

#### `supplier_products`

- **Purpose:** Maps which internal suppliers supply which org SKUs and default unit cost (minor units).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `supplier_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `default_unit_cost_minor bigint NOT NULL CHECK (default_unit_cost_minor >= 0 AND default_unit_cost_minor <= 9007199254740991)`
  - `is_preferred boolean NOT NULL DEFAULT false`
  - `is_active boolean NOT NULL DEFAULT true`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Foreign Keys & Constraints:**
  - `FOREIGN KEY (organization_id, supplier_id) REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE RESTRICT`
  - `UNIQUE (organization_id, supplier_id, product_id)`

---

### 3.4 Sales & Returns

#### `sales`

- **Purpose:** Completed branch sales headers (`BR-SALE-01`–`04`, `BR-RPT-02`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `branch_id uuid NOT NULL`
  - `status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('DRAFT','COMPLETED','CANCELLED'))`
  - `currency_code char(3) NOT NULL`
  - `currency_minor_units smallint NOT NULL CHECK (currency_minor_units BETWEEN 0 AND 4)`
  - `total_minor bigint NOT NULL CHECK (total_minor >= 0 AND total_minor <= 9007199254740991)`
  - `created_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `idempotency_key text NOT NULL`
  - `completed_at timestamptz NOT NULL DEFAULT now()`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, branch_id, id)`
  - `UNIQUE (organization_id, idempotency_key)`
  - `INDEX idx_sales_org_branch_completed (organization_id, branch_id, completed_at DESC) WHERE status = 'COMPLETED'`
- **Updates/Deletes:** Immutable once `COMPLETED` (`BR-RPT-02` & `BR-SALE-01`).

#### `sale_items`

- **Purpose:** Snapshot line items for each sale (preserves historical unit price regardless of future catalog updates).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `branch_id uuid NOT NULL`
  - `sale_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `quantity integer NOT NULL CHECK (quantity >= 1)`
  - `unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0 AND unit_price_minor <= 9007199254740991)`
  - `line_total_minor bigint NOT NULL CHECK (line_total_minor = quantity::bigint * unit_price_minor AND line_total_minor <= 9007199254740991)`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, branch_id, sale_id) REFERENCES sales(organization_id, branch_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE RESTRICT`
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, sale_id, product_id)`

#### `returns`

- **Purpose:** Partial or full returns linked to an original `COMPLETED` sale (`BR-SALE-05`–`07`, `DEC-010`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `branch_id uuid NOT NULL`
  - `original_sale_id uuid NOT NULL`
  - `status text NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED'))`
  - `total_refund_minor bigint NOT NULL CHECK (total_refund_minor >= 0 AND total_refund_minor <= 9007199254740991)`
  - `reason text NOT NULL`
  - `created_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `idempotency_key text NOT NULL`
  - `completed_at timestamptz NOT NULL DEFAULT now()`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, branch_id, original_sale_id) REFERENCES sales(organization_id, branch_id, id) ON DELETE RESTRICT`
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, idempotency_key)`
  - `INDEX idx_returns_org_branch_completed (organization_id, branch_id, completed_at DESC)`

#### `return_items`

- **Purpose:** Returned quantities with `RESTOCKABLE` vs `NON_RESTOCKABLE` classification.
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `return_id uuid NOT NULL`
  - `sale_item_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `quantity integer NOT NULL CHECK (quantity >= 1)`
  - `condition text NOT NULL CHECK (condition IN ('RESTOCKABLE','NON_RESTOCKABLE'))`
  - `unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0 AND unit_price_minor <= 9007199254740991)`
  - `refund_amount_minor bigint NOT NULL CHECK (refund_amount_minor = quantity::bigint * unit_price_minor AND refund_amount_minor <= 9007199254740991)`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, return_id) REFERENCES returns(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, sale_item_id) REFERENCES sale_items(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE RESTRICT`
  - `INDEX idx_return_items_sale_item (organization_id, sale_item_id)` _(speeds cumulative returned-qty checks)_

---

### 3.5 Inter-Branch Transfers

#### `transfers`

- **Purpose:** Same-organization inter-branch stock transfers (`DEC-006`, `DEC-007`, `DEC-009`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `source_branch_id uuid NOT NULL`
  - `destination_branch_id uuid NOT NULL`
  - `status text NOT NULL CHECK (status IN ('DRAFT','REQUESTED','APPROVED','DISPATCHED','RECEIVED','REJECTED','CANCELLED'))`
  - `source_proposal_id uuid NULL` _(populated when created by executing an approved `TRANSFER_PROPOSAL`)_
  - `created_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `last_edited_by uuid NULL REFERENCES user_profiles(id)`
  - `approved_by uuid NULL REFERENCES user_profiles(id)`
  - `approved_at timestamptz NULL`
  - `dispatched_by uuid NULL REFERENCES user_profiles(id)`
  - `dispatched_at timestamptz NULL`
  - `received_by uuid NULL REFERENCES user_profiles(id)`
  - `received_at timestamptz NULL`
  - `rejected_by uuid NULL REFERENCES user_profiles(id)`
  - `rejected_at timestamptz NULL`
  - `rejection_reason text NULL`
  - `cancelled_by uuid NULL REFERENCES user_profiles(id)`
  - `cancelled_at timestamptz NULL`
  - `cancellation_reason text NULL`
  - `version integer NOT NULL DEFAULT 1`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, source_branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, destination_branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, source_proposal_id) REFERENCES proposals(organization_id, id) ON DELETE RESTRICT`
  - `CHECK (source_branch_id <> destination_branch_id)`
  - `CHECK (approved_by IS NULL OR (approved_by <> created_by AND (last_edited_by IS NULL OR approved_by <> last_edited_by)))`
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, source_proposal_id)` _(prevents duplicate transfer creation from same proposal)_
  - `INDEX idx_transfers_org_status (organization_id, status, source_branch_id, destination_branch_id)`

#### `transfer_items`

- **Purpose:** Line-item quantities for full-quantity transfers (`DEC-007`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `transfer_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `quantity integer NOT NULL CHECK (quantity >= 1)`
- **Constraints:** `FOREIGN KEY (organization_id, transfer_id) REFERENCES transfers(organization_id, id) ON DELETE CASCADE`, `FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE RESTRICT`, `UNIQUE (organization_id, transfer_id, product_id)`.

---

### 3.6 Procurement & Goods Receipts

#### `purchase_orders`

- **Purpose:** Internal purchase orders directed to a specific branch (`BR-PROC-01`–`02`, `DEC-006`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `supplier_id uuid NOT NULL`
  - `destination_branch_id uuid NOT NULL`
  - `status text NOT NULL CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','PARTIALLY_RECEIVED','RECEIVED','REJECTED','CANCELLED'))`
  - `is_internal_only boolean NOT NULL DEFAULT true CHECK (is_internal_only = true)`
  - `currency_code char(3) NOT NULL`
  - `currency_minor_units smallint NOT NULL CHECK (currency_minor_units BETWEEN 0 AND 4)`
  - `total_minor bigint NOT NULL CHECK (total_minor >= 0 AND total_minor <= 9007199254740991)`
  - `source_proposal_id uuid NULL`
  - `created_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `last_edited_by uuid NULL REFERENCES user_profiles(id)`
  - `approved_by uuid NULL REFERENCES user_profiles(id)`
  - `approved_at timestamptz NULL`
  - `rejected_by uuid NULL REFERENCES user_profiles(id)`
  - `rejected_at timestamptz NULL`
  - `rejection_reason text NULL`
  - `cancelled_by uuid NULL REFERENCES user_profiles(id)`
  - `cancelled_at timestamptz NULL`
  - `cancellation_reason text NULL`
  - `version integer NOT NULL DEFAULT 1`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, supplier_id) REFERENCES suppliers(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, destination_branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, source_proposal_id) REFERENCES proposals(organization_id, id) ON DELETE RESTRICT`
  - `CHECK (approved_by IS NULL OR (approved_by <> created_by AND (last_edited_by IS NULL OR approved_by <> last_edited_by)))`
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, source_proposal_id)`
  - `INDEX idx_po_org_status_branch (organization_id, status, destination_branch_id)`

#### `purchase_order_items`

- **Purpose:** Line items tracking `ordered_qty` vs cumulative `received_qty` (`DEC-008` enforced at DB level!).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `purchase_order_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `ordered_qty integer NOT NULL CHECK (ordered_qty >= 1)`
  - `received_qty integer NOT NULL DEFAULT 0 CHECK (received_qty >= 0 AND received_qty <= ordered_qty)`
  - `unit_cost_minor bigint NOT NULL CHECK (unit_cost_minor >= 0 AND unit_cost_minor <= 9007199254740991)`
  - `line_total_minor bigint NOT NULL CHECK (line_total_minor = ordered_qty::bigint * unit_cost_minor AND line_total_minor <= 9007199254740991)`
- **Constraints:**
  - `FOREIGN KEY (organization_id, purchase_order_id) REFERENCES purchase_orders(organization_id, id) ON DELETE CASCADE`
  - `FOREIGN KEY (organization_id, product_id) REFERENCES products(organization_id, id) ON DELETE RESTRICT`
  - `UNIQUE (organization_id, id)`
  - `UNIQUE (organization_id, purchase_order_id, product_id)`

#### `goods_receipts` & `goods_receipt_items`

- **`goods_receipts`:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `purchase_order_id uuid NOT NULL`
  - `destination_branch_id uuid NOT NULL`
  - `received_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `idempotency_key text NOT NULL`
  - `notes text NULL`
  - `received_at timestamptz NOT NULL DEFAULT now()`
  - Constraints: `FOREIGN KEY (organization_id, purchase_order_id) REFERENCES purchase_orders(organization_id, id) ON DELETE RESTRICT`, `FOREIGN KEY (organization_id, destination_branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`, `UNIQUE (organization_id, id)`, `UNIQUE (organization_id, idempotency_key)`.
- **`goods_receipt_items`:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `goods_receipt_id uuid NOT NULL`
  - `purchase_order_item_id uuid NOT NULL`
  - `product_id uuid NOT NULL`
  - `received_qty integer NOT NULL CHECK (received_qty >= 1)`
  - Constraints: composite FKs to `goods_receipts(organization_id, id)`, `purchase_order_items(organization_id, id)`, `products(organization_id, id)`.

---

### 3.7 AI Runs, Proposals, Approvals, Executions, Idempotency & Audit

#### `agent_runs` & `agent_steps`

- **`agent_runs`:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `initiated_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `agent_name text NOT NULL CHECK (agent_name IN ('inventory','procurement','sales_intelligence','coordinator'))`
  - `run_kind text NOT NULL CHECK (run_kind IN ('QA','PROPOSAL_GENERATION'))`
  - `model_provider text NOT NULL`, `model_id text NOT NULL`
  - `status text NOT NULL CHECK (status IN ('COMPLETED','FAILED','DEGRADED_PROVIDER_UNAVAILABLE'))`
  - `input_summary text NOT NULL`, `output_summary text NULL` _(redacted summaries, no secrets)_
  - `prompt_tokens integer NULL`, `completion_tokens integer NULL`, `duration_ms integer NULL`
  - `error_code text NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - Constraints: `UNIQUE (organization_id, id)`, `INDEX idx_agent_runs_org_time (organization_id, created_at DESC)`.
- **`agent_steps`:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `agent_run_id uuid NOT NULL`
  - `step_number integer NOT NULL CHECK (step_number >= 1)`
  - `agent_name text NOT NULL`, `tool_name text NULL`
  - `tool_args_redacted jsonb NULL`, `tool_result_summary jsonb NULL`, `evidence_refs jsonb NULL`
  - `status text NOT NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - Constraints: `FOREIGN KEY (organization_id, agent_run_id) REFERENCES agent_runs(organization_id, id) ON DELETE CASCADE`, `UNIQUE (agent_run_id, step_number)`.

#### `proposals`

- **Purpose:** Current state header for AI-generated action proposals (`DEC-012`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `proposal_type text NOT NULL CHECK (proposal_type IN ('TRANSFER_PROPOSAL','INTERNAL_PO_PROPOSAL'))`
  - `target_branch_id uuid NOT NULL`
  - `source_branch_id uuid NULL` _(required non-null & `<> target_branch_id` when `TRANSFER_PROPOSAL`; null when `INTERNAL_PO_PROPOSAL`)_
  - `status text NOT NULL CHECK (status IN ('PENDING_REVIEW','APPROVED','REJECTED','EXPIRED','EXECUTED','EXECUTION_FAILED'))`
  - `current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1)`
  - `current_payload_hash char(64) NOT NULL`
  - `agent_run_id uuid NULL`
  - `requested_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `last_edited_by uuid NULL REFERENCES user_profiles(id)`
  - `approved_by uuid NULL REFERENCES user_profiles(id)`
  - `approved_at timestamptz NULL`
  - `rejected_by uuid NULL REFERENCES user_profiles(id)`
  - `rejected_at timestamptz NULL`
  - `rejection_reason text NULL`
  - `failure_reason text NULL`
  - `expires_at timestamptz NOT NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `updated_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, target_branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, source_branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `FOREIGN KEY (organization_id, agent_run_id) REFERENCES agent_runs(organization_id, id) ON DELETE SET NULL`
  - `CHECK ((proposal_type = 'TRANSFER_PROPOSAL' AND source_branch_id IS NOT NULL AND source_branch_id <> target_branch_id) OR (proposal_type = 'INTERNAL_PO_PROPOSAL' AND source_branch_id IS NULL))`
  - `CHECK (approved_by IS NULL OR (approved_by <> requested_by AND (last_edited_by IS NULL OR approved_by <> last_edited_by)))`
  - `UNIQUE (organization_id, id)`
  - `INDEX idx_proposals_org_status_exp (organization_id, status, expires_at)`

#### `proposal_versions`

- **Purpose:** Immutable payload snapshots for every proposal version (`1..N`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `proposal_id uuid NOT NULL`
  - `version_number integer NOT NULL CHECK (version_number >= 1)`
  - `payload_json jsonb NOT NULL`
  - `payload_hash char(64) NOT NULL`
  - `rationale_summary text NOT NULL`
  - `evidence_refs jsonb NOT NULL`
  - `edited_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Constraints:** `FOREIGN KEY (organization_id, proposal_id) REFERENCES proposals(organization_id, id) ON DELETE RESTRICT`, `UNIQUE (organization_id, proposal_id, version_number)`. Append-only.

#### `proposal_approvals`

- **Purpose:** Immutable review history recording approvals/rejections tied to exact version & payload hash.
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `proposal_id uuid NOT NULL`
  - `version_number integer NOT NULL`
  - `payload_hash char(64) NOT NULL`
  - `decision text NOT NULL CHECK (decision IN ('APPROVED','REJECTED'))`
  - `decided_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `reason text NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Constraints:** `FOREIGN KEY (organization_id, proposal_id, version_number) REFERENCES proposal_versions(organization_id, proposal_id, version_number) ON DELETE RESTRICT`. Append-only.

#### `proposal_executions`

- **Purpose:** Immutable execution log preventing duplicate document generation and recording precondition failures.
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL`
  - `proposal_id uuid NOT NULL`
  - `version_number integer NOT NULL`
  - `payload_hash char(64) NOT NULL`
  - `executed_by uuid NOT NULL REFERENCES user_profiles(id)`
  - `status text NOT NULL CHECK (status IN ('SUCCEEDED','FAILED'))`
  - `created_document_type text NULL CHECK (created_document_type IN ('TRANSFER','PURCHASE_ORDER'))`
  - `created_document_id uuid NULL`
  - `failure_reason text NULL`
  - `idempotency_key text NOT NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Constraints:**
  - `FOREIGN KEY (organization_id, proposal_id, version_number) REFERENCES proposal_versions(organization_id, proposal_id, version_number) ON DELETE RESTRICT`
  - `UNIQUE (organization_id, idempotency_key)`
  - `CREATE UNIQUE INDEX idx_proposal_exec_one_success ON proposal_executions (organization_id, proposal_id) WHERE status = 'SUCCEEDED'`
- **Append-only.**

#### `idempotency_keys`

- **Purpose:** Transactionally stores operation outcome alongside business mutations to handle retries, concurrent duplicates, and lost responses (`BR-SALE-04`, `BR-INV-06`, `BR-SALE-07`, `BR-TRF-05`, `BR-PROC-05`, `BR-AI-07`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `operation text NOT NULL`
  - `idempotency_key text NOT NULL`
  - `actor_id uuid NOT NULL REFERENCES user_profiles(id)`
  - `request_hash char(64) NOT NULL`
  - `status text NOT NULL CHECK (status IN ('IN_PROGRESS','COMPLETED'))`
  - `response_status integer NULL`
  - `response_body jsonb NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
  - `expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days')`
- **Constraints & Indexes:** `UNIQUE (organization_id, operation, idempotency_key)`, `INDEX idx_idem_expires (expires_at)`.
- **Retention:** Expired keys (`> 30 days`) may be purged by explicit maintenance; permanent business uniqueness constraints (`sales`, `returns`, `goods_receipts`, `proposal_executions`) protect long-term invariants independently.

#### `audit_logs`

- **Purpose:** Chronological immutable audit log across all business domains, memberships, AI runs, and approvals (`BR-SEC-04`).
- **Columns:**
  - `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`
  - `organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT`
  - `branch_id uuid NULL`
  - `actor_id uuid NULL REFERENCES user_profiles(id)` _(NULL permitted only for system expiry sweep)_
  - `actor_role text NOT NULL`
  - `entity_type text NOT NULL`
  - `entity_id uuid NOT NULL`
  - `action text NOT NULL`
  - `before_state jsonb NULL`
  - `after_state jsonb NULL`
  - `metadata jsonb NULL`
  - `created_at timestamptz NOT NULL DEFAULT now()`
- **Constraints & Indexes:**
  - `FOREIGN KEY (organization_id, branch_id) REFERENCES branches(organization_id, id) ON DELETE RESTRICT`
  - `INDEX idx_audit_org_time (organization_id, created_at DESC)`
  - `INDEX idx_audit_org_branch_time (organization_id, branch_id, created_at DESC)`
  - `INDEX idx_audit_entity (organization_id, entity_type, entity_id)`
- **Updates/Deletes:** Revoked for `anon` and `authenticated`; blocked by `BEFORE UPDATE OR DELETE` trigger (subject to the privileged database operator boundary documented in §1).

---

## 4. Persistent Jobs Assessment

Persistent background job tables (e.g., pg-boss or worker queues) are **not needed** in MVP:

- Proposal expiry uses real-time predicate evaluation (`expires_at <= now()`) on reads/approvals/executions plus optional stateless cron sweep (`fn_expire_stale_proposals`).
- All transactional business mutations execute synchronously inside single ACID PostgreSQL RPC calls.
