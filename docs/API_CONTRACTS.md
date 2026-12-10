# API & Transaction Contracts — EnterprisePilot

**Related:** [ARCHITECTURE](ARCHITECTURE.md) | [DATABASE](DATABASE.md) | [SECURITY_DESIGN](SECURITY_DESIGN.md) | [WORKFLOWS](WORKFLOWS.md) | [REQUIREMENTS_TRACEABILITY](REQUIREMENTS_TRACEABILITY.md)

_(Contract blueprint for Stages 04–13; no implementation files exist at Stage 03.)_

---

## 1. Server Action vs. Route Handler Boundary

| Mechanism                                               | Used For                                                                                                                                                                                                                                                                                                                                                                                       | Why                                                                                                                                                                  |
| :------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Next.js Server Actions (`'use server'`)**             | All UI-triggered business & admin mutations (`adjustStock`, `upsertProduct`, `recordSale`, `recordReturn`, `createTransfer`, `reviewTransfer`, `dispatchTransfer`, `receiveTransfer`, `cancelTransfer`, `upsertSupplier`, `createPurchaseOrder`, `reviewPurchaseOrder`, `cancelPurchaseOrder`, `recordGoodsReceipt`, `editProposal`, `reviewProposal`, `executeProposal`, `manageMembership`). | Cookie-authenticated human browser interactions, direct TypeScript DTO typing, form progressive integration, and automatic Next.js `revalidatePath()` cache updates. |
| **Next.js Route Handlers (`src/app/api/.../route.ts`)** | `POST /api/ai/chat` (streaming Vercel AI SDK responses), `POST /api/ai/proposals` (bounded multi-agent orchestration), `GET /api/reports/export` (streaming CSV/JSON file download headers), `GET /api/cron/expire-proposals` (optional `CRON_SECRET` sweep), `GET /api/health` (readiness probe).                                                                                             | Streaming HTTP responses, custom `Content-Disposition` attachment downloads, or non-UI machine triggers (`CRON_SECRET`).                                             |

---

## 2. Cross-Cutting Contract Standards

### 2.1 Serialization, Pagination, and Bounded Filters

- **Money:** All monetary fields in requests/responses are **safe integers** (`number`, validated `Number.isSafeInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER`) representing minor units, paired with `currencyCode` (`"USD"`, etc.) and `currencyMinorUnits` (`0..4`).
- **Timestamps & Dates:** Timestamps serialize as UTC ISO-8601 strings (`YYYY-MM-DDTHH:mm:ss.sssZ`). Reporting date filters (`startDate`, `endDate`) use `YYYY-MM-DD` strings interpreted in `organization.timezone`.
- **Pagination & Bounds:** List endpoints/queries enforce `limit` (`default: 50`, `max: 100`) and cursor/offset pagination (`{ items, nextCursor, totalCount }`). Reporting queries enforce `endDate - startDate <= 366 days`.
- **Stale-Update Detection:** Mutable entities (`products`, `transfers`, `purchase_orders`, `proposals`) accept `expectedVersion: number`; `reviewProposal` and `executeProposal` additionally require `expectedPayloadHash: string` (`char(64)`). Mismatches return `409 STALE_STATE`.

### 2.2 Idempotency Semantics & Concurrency Handling

- **Scope:** `(organization_id, operation, idempotency_key)`. Keys are client-generated UUIDv4 strings (`16..128` chars).
- **Retention:** Stored in `idempotency_keys` for `30 days`; permanent business unique indexes (`sales`, `returns`, `goods_receipts`, `proposal_executions`) protect forever against duplicate documents.
- **Same Key + Different Input (`request_hash` mismatch):** Returns `409 IDEMPOTENCY_CONFLICT` without mutating state.
- **Simultaneous Requests with Same Key:** Inside the PostgreSQL RPC transaction:
  1. `INSERT INTO public.idempotency_keys (..., status='IN_PROGRESS') ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING`.
  2. If `FOUND` (inserted), Request 1 holds the uncommitted row lock and executes the business mutation; Request 2's concurrent `INSERT ... ON CONFLICT` **blocks on PostgreSQL's unique index lock** until Request 1 commits or rolls back!
  3. If Request 1 rolls back (e.g., `422 INSUFFICIENT_STOCK`), the `IN_PROGRESS` row vanishes automatically—no stuck locks!
  4. If Request 1 commits (updating `status = 'COMPLETED'`, `response_status`, `response_body` **in the same transaction** as the business mutation), Request 2 unblocks, selects the committed `idempotency_keys` row, verifies `request_hash`, and immediately returns the stored `response_body` (`Atomic storage of business and idempotency results`).

### 2.3 Canonical Error Envelope

```typescript
type ActionResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: {
        code:
          | "UNAUTHENTICATED" // 401
          | "FORBIDDEN" // 403
          | "NOT_FOUND" // 404 (also used to mask cross-org IDs)
          | "VALIDATION_ERROR" // 400
          | "STALE_STATE" // 409
          | "IDEMPOTENCY_CONFLICT" // 409
          | "INVALID_STATE" // 409
          | "PROPOSAL_EXPIRED" // 409
          | "INSUFFICIENT_STOCK" // 422
          | "OVER_RETURN" // 422
          | "OVER_RECEIPT" // 422
          | "PRECONDITION_FAILED" // 422 (live stock/price/entity checks failed at proposal execution)
          | "SELF_APPROVAL_FORBIDDEN" // 403
          | "AI_UNAVAILABLE" // 503 (graceful degradation only on AI routes)
          | "INTERNAL_ERROR"; // 500
        message: string; // Safe, non-leaking user explanation
        details?: Record<string, unknown>;
      };
    };
```

---

## 3. Core Operation Contracts

| Operation                            | Entry Point                                                           | Roles & Scope                                                                                          | Input Schema (Key Fields)                                                                                                                                                                                            | Response `data`                                                                          | Transaction & Idempotency                                                                                    | Audit Event                                                                               | Stories / ACs                                   |
| :----------------------------------- | :-------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- | :---------------------------------------------- |
| **Stock Receipt / Adjustment**       | `adjustStockAction`                                                   | `org_admin` (Org), `branch_manager` (Branch)                                                           | `{ branchId, productId, availableDelta: int!=0, reasonCode, notes?, idempotencyKey }`                                                                                                                                | `{ ledgerEntryId, availableQty, inTransitQty }`                                          | `fn_record_stock_adjustment`; required key                                                                   | `inventory.adjusted`                                                                      | `INV-002` / `AC-INV-02`, `AC-SEC-02`            |
| **Product Upsert**                   | `upsertProductAction`                                                 | `org_admin`, `procurement_manager` (Org)                                                               | `{ productId?, sku, name, description?, category?, unitPriceMinor: int>=0, reorderThreshold: int>=0, isActive, expectedVersion? }`                                                                                   | `{ productId, sku, version, updatedAt }`                                                 | `fn_upsert_product`                                                                                          | `product.created` / `product.updated`                                                     | `INV-001` / `AC-INV-01`, `AC-SALE-04`           |
| **Membership Management**            | `manageMembershipAction`                                              | `org_admin` (Org only)                                                                                 | `{ targetUserId, role, branchIds[], isActive }`                                                                                                                                                                      | `{ membershipId, role, branchIds }`                                                      | `fn_manage_membership` (guards `>=1` admin & org match)                                                      | `membership.updated`                                                                      | `AUTH-002` / `AC-SEC-04`, `AC-AUD-01`           |
| **Record Sale**                      | `recordSaleAction`                                                    | `org_admin`, `branch_manager` (Branch), `sales_staff` (Branch)                                         | `{ branchId, items: [{ productId, quantity: int>=1 }], idempotencyKey }`                                                                                                                                             | `{ saleId, totalMinor, currencyCode, completedAt, items }`                               | `fn_record_sale`; required key; locks stock `ORDER BY product_id`                                            | `sale.completed`                                                                          | `SALE-001` / `AC-SALE-01`–`04`                  |
| **Record Return**                    | `recordReturnAction`                                                  | `org_admin`, `branch_manager` (Branch), `sales_staff` (Branch)                                         | `{ branchId, originalSaleId, reason, items: [{ saleItemId, quantity: int>=1, condition: 'RESTOCKABLE'                                                                                                                | 'NON_RESTOCKABLE' }], idempotencyKey }`                                                  | `{ returnId, totalRefundMinor, completedAt, items }`                                                         | `fn_record_return`; required key; locks `sale_items` & `branch_stock`                     | `return.completed`                              | `RET-001` / `AC-RET-01`–`03`         |
| **Create / Submit Transfer**         | `createTransferAction`                                                | `org_admin`, `procurement_manager` (Org), `branch_manager` (Source or Dest)                            | `{ sourceBranchId, destinationBranchId, submitNow: boolean, items: [{ productId, quantity: int>=1 }], idempotencyKey? }`                                                                                             | `{ transferId, status, version }`                                                        | `fn_create_transfer`                                                                                         | `transfer.created` / `transfer.submitted`                                                 | `TRF-001` / `AC-TRF-02`, `AC-SEC-02`            |
| **Review Transfer**                  | `reviewTransferAction`                                                | `org_admin` (Org), Source `branch_manager`                                                             | `{ transferId, decision: 'APPROVED'                                                                                                                                                                                  | 'REJECTED', reason?, expectedVersion }`                                                  | `{ transferId, status, version }`                                                                            | `fn_review_transfer` (`!= creator`)                                                       | `transfer.approved` / `transfer.rejected`       | `TRF-001` / `AC-TRF-02`              |
| **Dispatch Transfer**                | `dispatchTransferAction`                                              | `org_admin` (Org), Source `branch_manager`                                                             | `{ transferId, expectedVersion, idempotencyKey }`                                                                                                                                                                    | `{ transferId, status: 'DISPATCHED', ledgerEntryIds }`                                   | `fn_dispatch_transfer`; required key                                                                         | `transfer.dispatched`                                                                     | `TRF-001` / `AC-TRF-01`, `AC-TRF-02`            |
| **Receive Transfer**                 | `receiveTransferAction`                                               | `org_admin` (Org), Dest `branch_manager`                                                               | `{ transferId, expectedVersion, idempotencyKey }`                                                                                                                                                                    | `{ transferId, status: 'RECEIVED', ledgerEntryIds }`                                     | `fn_receive_transfer`; required key                                                                          | `transfer.received`                                                                       | `TRF-001` / `AC-TRF-01`, `AC-TRF-02`            |
| **Cancel Transfer**                  | `cancelTransferAction`                                                | `org_admin`, `branch_manager` (Source/Dest requester), `procurement_manager` (own `DRAFT`/`REQUESTED`) | `{ transferId, reason, expectedVersion }`                                                                                                                                                                            | `{ transferId, status: 'CANCELLED' }`                                                    | `fn_cancel_transfer`                                                                                         | `transfer.cancelled`                                                                      | `TRF-001` / `AC-TRF-02`                         |
| **Supplier Upsert**                  | `upsertSupplierAction`                                                | `org_admin`, `procurement_manager` (Org)                                                               | `{ supplierId?, code, name, leadTimeDays: int>=0, contactNotes?, isActive }`                                                                                                                                         | `{ supplierId, code }`                                                                   | `fn_upsert_supplier`                                                                                         | `supplier.created` / `supplier.updated`                                                   | `PROC-001` / `AC-PROC-01`                       |
| **Create / Submit PO**               | `createPurchaseOrderAction`                                           | `org_admin`, `procurement_manager` (Org)                                                               | `{ supplierId, destinationBranchId, submitNow: boolean, items: [{ productId, orderedQty: int>=1, unitCostMinor: int>=0 }], idempotencyKey? }`                                                                        | `{ purchaseOrderId, status: 'DRAFT'                                                      | 'PENDING_APPROVAL', isInternalOnly: true, totalMinor }`                                                      | `fn_create_po`                                                                            | `po.created` / `po.submitted`                   | `PROC-002` / `AC-PROC-01`            |
| **Review / Cancel PO**               | `reviewPurchaseOrderAction` / `cancelPurchaseOrderAction`             | `org_admin`, `procurement_manager` (Org)                                                               | `{ purchaseOrderId, decision/reason, expectedVersion }`                                                                                                                                                              | `{ purchaseOrderId, status, version }`                                                   | `fn_review_po` (`!= creator`) / `fn_cancel_po` (`received_qty == 0`)                                         | `po.approved` / `po.rejected` / `po.cancelled`                                            | `PROC-002` / `AC-PROC-01`, `AC-PROC-04`         |
| **Goods Receipt**                    | `recordGoodsReceiptAction`                                            | `org_admin`, `procurement_manager` (Org), Dest `branch_manager`                                        | `{ purchaseOrderId, notes?, items: [{ purchaseOrderItemId, receivedQty: int>=1 }], idempotencyKey }`                                                                                                                 | `{ goodsReceiptId, poStatus, remainingByItem }`                                          | `fn_record_goods_receipt`; required key                                                                      | `po.goods_receipt_recorded`                                                               | `PROC-003` / `AC-PROC-02`, `AC-PROC-03`         |
| **Sales Report / Export**            | SSR Service + `GET /api/reports/export`                               | `org_admin`, `read_only_analyst`, `procurement_manager` (Org), `branch_manager` (Branch)               | `?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD&branchId?&format=csv                                                                                                                                                       | json`                                                                                    | `{ currencyCode, currencyMinorUnits, timezone, branches: [{ grossMinor, returnsMinor, netMinor }], totals }` | Read-only SQL aggregation in `organizations.timezone`                                     | `report.exported` (on export)                   | `RPT-001` / `AC-RPT-01`, `AC-SEC-02` |
| **AI Q&A / Proposal Run**            | `POST /api/ai/chat`, `POST /api/ai/proposals`                         | Q&A: all 5 roles (scoped). Proposals: `org_admin`, `procurement_manager`                               | `{ messages / targetBranchId, productIds? }`                                                                                                                                                                         | Streamed grounded text / `{ proposalId, version: 1, payloadHash, expiresAt }`            | Read tools + `fn_create_proposal` + `fn_log_agent_run`                                                       | `agent.run_completed`, `proposal.created`                                                 | `AI-001`, `AI-002`, `OPS-001` / `AC-AI-01`–`04` |
| **Proposal Edit / Review / Execute** | `editProposalAction`, `reviewProposalAction`, `executeProposalAction` | `org_admin`, Source `branch_manager` (transfer), `procurement_manager` (PO)                            | Edit: `{ proposalId, payload, expectedVersion }`; Review: `{ proposalId, decision, reason?, expectedVersion, expectedPayloadHash }`; Execute: `{ proposalId, expectedVersion, expectedPayloadHash, idempotencyKey }` | `{ proposalId, status, version, payloadHash, createdDocumentType?, createdDocumentId? }` | `fn_edit_proposal`, `fn_review_proposal`, `fn_execute_proposal`; required key on execute                     | `proposal.edited`, `proposal.approved`/`rejected`, `proposal.executed`/`execution_failed` | `APR-001` / `AC-APR-01`–`03`                    |

---

## 4. Transactional Pseudocode for Critical Concurrent Operations

### 4.1 `fn_record_sale` (`SALE-001`)

```sql
-- Inside PostgreSQL SECURITY DEFINER RPC (single ACID transaction)
1. v_uid := auth.uid(); IF v_uid IS NULL THEN RAISE UNAUTHENTICATED;
2. SELECT organization_id, role INTO v_org, v_role FROM active membership;
   ASSERT v_role IN ('org_admin','branch_manager','sales_staff')
          AND private.has_branch_access(v_org, p_branch_id);
3. Verify branch active in v_org; normalize & sort p_items by product_id ASC (merge duplicate SKUs).
4. Acquire idempotency slot:
   INSERT INTO idempotency_keys(organization_id, operation, idempotency_key, actor_id, request_hash, status)
   VALUES (v_org, 'record_sale', p_idem_key, v_uid, p_req_hash, 'IN_PROGRESS')
   ON CONFLICT (organization_id, operation, idempotency_key) DO NOTHING;
   IF NOT FOUND THEN
     SELECT * INTO v_idem FROM idempotency_keys WHERE ...;
     IF v_idem.request_hash <> p_req_hash THEN RAISE IDEMPOTENCY_CONFLICT;
     RETURN v_idem.response_body;
   END IF;
5. Lock branch_stock rows in deterministic ascending order:
   SELECT bs.id, bs.product_id, bs.available_qty, p.unit_price_minor, p.is_active
   FROM branch_stock bs JOIN products p USING (organization_id, product_id)
   WHERE bs.organization_id = v_org AND bs.branch_id = p_branch_id
     AND bs.product_id = ANY(sorted_product_ids)
   ORDER BY bs.product_id ASC FOR UPDATE OF bs;
6. Verify every requested product exists, is_active = true, and bs.available_qty >= item.quantity;
   IF ANY fails -> RAISE INSUFFICIENT_STOCK (transaction rolls back completely, including idempotency row).
7. Compute line_total_minor = quantity::bigint * unit_price_minor and total_minor server-side; assert <= 9007199254740991.
8. INSERT INTO sales (...) VALUES (..., 'COMPLETED', total_minor, ...);
9. INSERT INTO sale_items (...) + UPDATE branch_stock SET available_qty = available_qty - qty
   + INSERT INTO stock_ledger (reason_code='SALE', available_delta=-qty, in_transit_delta=0);
10. INSERT INTO audit_logs (...);
11. UPDATE idempotency_keys SET status='COMPLETED', response_status=200, response_body=v_result WHERE id=v_idem.id;
12. RETURN v_result;
```

### 4.2 `fn_record_return` (`RET-001`)

```sql
1. Authenticate + verify active role in ('org_admin','branch_manager','sales_staff') + branch access.
2. Acquire idempotency slot ('record_return', p_idem_key, p_req_hash); replay if already COMPLETED.
3. Verify original sale belongs to (v_org, p_branch_id) and status = 'COMPLETED'.
4. Lock target sale_items in deterministic order (ORDER BY id ASC FOR UPDATE)
   and target branch_stock rows (ORDER BY product_id ASC FOR UPDATE) when any line is RESTOCKABLE.
5. For each requested return line:
   SELECT COALESCE(SUM(ri.quantity), 0) INTO v_prior_returned
   FROM return_items ri JOIN returns r ON (r.organization_id, r.id) = (ri.organization_id, ri.return_id)
   WHERE ri.organization_id = v_org AND ri.sale_item_id = line.sale_item_id AND r.status = 'COMPLETED';
   v_remaining := sale_item.quantity - v_prior_returned;
   IF line.quantity > v_remaining THEN RAISE OVER_RETURN (detail: remaining=v_remaining);
6. Compute refund_amount_minor = line.quantity::bigint * sale_item.unit_price_minor and total_refund_minor.
7. INSERT returns ('COMPLETED') + return_items.
8. For RESTOCKABLE lines: UPDATE branch_stock SET available_qty = available_qty + qty
   + INSERT stock_ledger (reason_code='RETURN_RESTOCK', available_delta=+qty, in_transit_delta=0).
   For NON_RESTOCKABLE lines: INSERT stock_ledger (reason_code='RETURN_DAMAGED', available_delta=0, in_transit_delta=0).
9. INSERT audit_logs + UPDATE idempotency_keys ('COMPLETED', v_result); RETURN v_result.
```

### 4.3 `fn_dispatch_transfer` (`TRF-001`)

```sql
1. Authenticate + verify role='org_admin' OR (role='branch_manager' AND source branch access).
2. Acquire idempotency slot ('dispatch_transfer', p_idem_key, p_req_hash); replay if COMPLETED.
3. SELECT * INTO v_trf FROM transfers WHERE organization_id=v_org AND id=p_transfer_id FOR UPDATE;
   IF v_trf.status <> 'APPROVED' THEN RAISE INVALID_STATE;
   IF v_trf.version <> p_expected_version THEN RAISE STALE_STATE;
4. Lock BOTH source and destination branch_stock rows in deterministic order:
   ORDER BY branch_id ASC, product_id ASC FOR UPDATE;
   (Ensure destination branch_stock row exists via INSERT ... ON CONFLICT DO NOTHING before lock!)
5. Verify for every transfer_item: source.available_qty >= item.quantity; ELSE RAISE INSUFFICIENT_STOCK.
6. UPDATE transfers SET status='DISPATCHED', dispatched_by=v_uid, dispatched_at=now(), version=version+1.
7. For each item:
   UPDATE source branch_stock SET available_qty = available_qty - qty;
   UPDATE dest branch_stock SET in_transit_qty = in_transit_qty + qty;
   INSERT stock_ledger (source_branch_id, available_delta=-qty, in_transit_delta=0, reason_code='TRANSFER_OUT');
   INSERT stock_ledger (destination_branch_id, available_delta=0, in_transit_delta=+qty, reason_code='IN_TRANSIT');
8. INSERT audit_logs + UPDATE idempotency_keys ('COMPLETED', v_result); RETURN v_result.
```

### 4.4 `fn_receive_transfer` (`TRF-001`)

```sql
1. Authenticate + verify role='org_admin' OR (role='branch_manager' AND destination branch access).
2. Acquire idempotency slot ('receive_transfer', p_idem_key, p_req_hash); replay if COMPLETED.
3. SELECT * INTO v_trf FROM transfers WHERE organization_id=v_org AND id=p_transfer_id FOR UPDATE;
   IF v_trf.status <> 'DISPATCHED' THEN RAISE INVALID_STATE;
   IF v_trf.version <> p_expected_version THEN RAISE STALE_STATE;
4. Lock destination branch_stock rows ORDER BY product_id ASC FOR UPDATE; verify in_transit_qty >= item.quantity.
5. UPDATE transfers SET status='RECEIVED', received_by=v_uid, received_at=now(), version=version+1.
6. UPDATE dest branch_stock SET in_transit_qty = in_transit_qty - qty, available_qty = available_qty + qty;
   INSERT stock_ledger (destination_branch_id, available_delta=+qty, in_transit_delta=-qty, reason_code='TRANSFER_IN').
7. INSERT audit_logs + UPDATE idempotency_keys ('COMPLETED', v_result); RETURN v_result.
```

### 4.5 `fn_record_goods_receipt` (`PROC-003`)

```sql
1. Authenticate + verify role IN ('org_admin','procurement_manager') OR (role='branch_manager' AND dest branch access).
2. Acquire idempotency slot ('record_goods_receipt', p_idem_key, p_req_hash); replay if COMPLETED.
3. Lock PO: SELECT * FROM purchase_orders WHERE organization_id=v_org AND id=p_po_id FOR UPDATE;
   IF v_po.status NOT IN ('APPROVED','PARTIALLY_RECEIVED') THEN RAISE INVALID_STATE;
4. Ensure destination `branch_stock` rows exist (`INSERT INTO branch_stock(organization_id, branch_id, product_id, available_qty, in_transit_qty) VALUES (v_org, v_po.destination_branch_id, pid, 0, 0) ON CONFLICT (organization_id, branch_id, product_id) DO NOTHING`), then lock target `purchase_order_items` (`ORDER BY id ASC FOR UPDATE`) and dest `branch_stock` (`ORDER BY product_id ASC FOR UPDATE`).
5. For each item: verify received_qty >= 1 AND poi.received_qty + item.received_qty <= poi.ordered_qty;
   ELSE RAISE OVER_RECEIPT.
6. INSERT goods_receipts + goods_receipt_items.
7. UPDATE purchase_order_items SET received_qty = received_qty + item.received_qty;
   UPDATE branch_stock SET available_qty = available_qty + item.received_qty;
   INSERT stock_ledger (destination_branch_id, reason_code='PO_RECEIPT', available_delta=+qty, in_transit_delta=0).
8. Check all items of PO: IF ALL(received_qty = ordered_qty) THEN v_new_status := 'RECEIVED' ELSE 'PARTIALLY_RECEIVED';
   UPDATE purchase_orders SET status = v_new_status, version = version + 1.
9. INSERT audit_logs + UPDATE idempotency_keys ('COMPLETED', v_result); RETURN v_result.
```

### 4.6 `fn_execute_proposal` (`APR-001`)

```sql
1. Authenticate + verify role IN ('org_admin', Source 'branch_manager' [for transfer], 'procurement_manager' [for PO]).
2. Acquire idempotency slot ('execute_proposal', p_idem_key, p_req_hash); replay if COMPLETED.
3. Lock proposal: SELECT * INTO v_prop FROM proposals WHERE organization_id=v_org AND id=p_proposal_id FOR UPDATE;
   IF v_prop.status <> 'APPROVED' THEN RAISE INVALID_STATE (explicitly blocks EXECUTION_FAILED/PENDING_REVIEW/etc.);
   IF v_prop.current_version <> p_expected_version OR v_prop.current_payload_hash <> p_expected_hash THEN RAISE STALE_STATE;
   IF v_prop.expires_at <= now() THEN
     UPDATE proposals SET status='EXPIRED', updated_at=now() WHERE id=p_proposal_id;
     INSERT audit_logs ('proposal.expired');
     UPDATE idempotency_keys SET status='COMPLETED', response_status=409, response_body={code:'PROPOSAL_EXPIRED'};
     RETURN 409 PROPOSAL_EXPIRED; -- commits EXPIRED transition without creating business doc!
   END IF;
4. Re-verify no prior SUCCEEDED execution exists (UNIQUE partial index on proposal_executions).
5. Load version payload from proposal_versions(proposal_id, current_version); verify live preconditions:
   - Active target/source branches, active SKUs;
   - If TRANSFER_PROPOSAL: lock source branch_stock ORDER BY product_id ASC; verify available_qty >= payload_qty;
   - If INTERNAL_PO_PROPOSAL: verify active internal supplier & supplier_products cost still matches approved payload_cost (or reject stale terms per AI_DESIGN).
6. IF live preconditions fail:
   UPDATE proposals SET status='EXECUTION_FAILED', failure_reason=v_reason, updated_at=now();
   INSERT proposal_executions (status='FAILED', failure_reason=v_reason, ...);
   INSERT audit_logs ('proposal.execution_failed');
   UPDATE idempotency_keys ('COMPLETED', 422, {status:'EXECUTION_FAILED', reason});
   RETURN 422 PRECONDITION_FAILED; -- commits EXECUTION_FAILED cleanly with zero business document!
7. ELSE (all valid):
   IF TRANSFER_PROPOSAL:
     INSERT transfers (status='APPROVED', source_proposal_id=v_prop.id,
       created_by=COALESCE(v_prop.last_edited_by, v_prop.requested_by),
       approved_by=v_prop.approved_by, approved_at=v_prop.approved_at) + transfer_items;
   IF INTERNAL_PO_PROPOSAL:
     INSERT purchase_orders (status='APPROVED', is_internal_only=true, source_proposal_id=v_prop.id,
       created_by=COALESCE(v_prop.last_edited_by, v_prop.requested_by),
       approved_by=v_prop.approved_by, approved_at=v_prop.approved_at) + purchase_order_items;
   UPDATE proposals SET status='EXECUTED', updated_at=now();
   INSERT proposal_executions (status='SUCCEEDED', created_document_type, created_document_id, ...);
   INSERT audit_logs ('proposal.executed');
   UPDATE idempotency_keys ('COMPLETED', 200, v_result);
   RETURN 200 v_result;
```

_(Notice: Steps 3 & 6 commit the terminal/failure status inside `fn_execute_proposal` while creating ZERO business documents and ZERO stock updates, so idempotency retries also replay the exact same outcome!)_
