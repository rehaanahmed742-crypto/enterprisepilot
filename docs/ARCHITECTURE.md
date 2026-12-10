# System Architecture — EnterprisePilot

**Related:** [PRD](PRD.md) | [DATABASE](DATABASE.md) | [SECURITY_DESIGN](SECURITY_DESIGN.md) | [WORKFLOWS](WORKFLOWS.md) | [API_CONTRACTS](API_CONTRACTS.md) | [AI_DESIGN](AI_DESIGN.md) | [DECISIONS](DECISIONS.md)

_(Note: All stack selections remain unimplemented architectural designs until Stage 04 scaffolding.)_

---

## 1. Architectural Style: Single Modular Monolith

EnterprisePilot is designed as **one modular Next.js App Router + TypeScript application** hosted on Vercel, backed by **Supabase PostgreSQL and Auth**, rather than microservices.

**Rationale:**

- Single repository, type-safe Zod/TypeScript domain contracts shared across UI, server actions, route handlers, and AI tools.
- Single deployment unit with zero inter-service RPC serialization drift or distributed-transaction complexity.
- All ACID transactional invariants and multi-tenant isolation live directly in PostgreSQL + Supabase RLS + transactional PL/pgSQL RPCs.

---

## 2. Execution Boundaries & Credential Placement

| Layer                                                          | Execution Environment                 | Permitted Credentials / Keys                                                                                                                                                               | Forbidden Access                                                                           |
| :------------------------------------------------------------- | :------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| **Browser UI (Client Components)**                             | User browser                          | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, HTTP-only session cookies (managed via `@supabase/ssr`)                                                                       | `SUPABASE_SERVICE_ROLE_KEY`, AI provider API keys, cron secrets, unvalidated raw DB writes |
| **Next.js Proxy (`proxy.ts`)**                                 | Next.js Node/Edge request interceptor | `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (cookie refresh only)                                                                                                          | Business DB writes, `SUPABASE_SERVICE_ROLE_KEY`, AI keys                                   |
| **Next.js Server Components, Server Actions & Route Handlers** | Vercel / Node.js server runtime       | User session cookie JWT (caller identity), `SUPABASE_SERVICE_ROLE_KEY` (**only** in tightly bounded cron/seed helpers—never in standard user routes), `AI_PROVIDER_API_KEY`, `CRON_SECRET` | Never leak server env vars into serialized Client Component props or responses             |
| **PostgreSQL / Supabase Auth**                                 | Supabase managed / Docker Postgres    | Database roles (`anon`, `authenticated`, `service_role`), `SECURITY DEFINER` RPCs with `SET search_path = ''`                                                                              | Client direct mutations on ledger/transaction/audit tables                                 |

---

## 3. Core Subsystem Boundaries

1. **UI & Server Rendering (`src/app`, `src/components`)**
   - Server Components fetch initial authorized read views using the caller's `@supabase/ssr` server client.
   - Client Components handle interactive forms (POS checkout, return quantities, transfer lines, proposal review) with Tailwind CSS + shadcn/ui and generate client-side UUID `idempotency_key`s per submission attempt.
   - UI hides unauthorized controls for usability only; **never** relied upon for security.
2. **Authentication & Authorization (`src/lib/auth`)**
   - `proxy.ts` refreshes Supabase Auth cookies via `@supabase/ssr` before pages/actions execute (`nextjs.org` Next.js 16 proxy convention; formerly `middleware.ts`).
   - Every Server Component, Server Action, and Route Handler calls `requireAuthorizedContext()` (`supabase.auth.getUser()`, NOT trusting unverified cookie claims alone, plus active `organization_memberships` and `member_branch_assignments` lookup).
3. **Input Validation (`src/lib/validation`)**
   - Pure Zod schemas validate request shapes, integer whole-unit quantities (`>= 1` or `!= 0` adjustments), UUIDs, IANA date parameters, and `idempotency_key` presence before invoking services.
4. **Business Services (`src/lib/services`)**
   - Stateless TypeScript domain orchestrators shared identically by Server Actions, Route Handlers, and AI SDK Tools (`BR-AI-02`).
   - Enforce read scoping, aggregate report formatting, payload canonicalization/SHA-256 hashing (`proposals`), and delegate all multi-table mutations to single atomic PostgreSQL RPC calls.
5. **Transactional Database Operations (`supabase/migrations/*` RPCs)**
   - **Explicit Transaction Ownership:** Because multiple sequential PostgREST queries via `@supabase/supabase-js` execute as separate HTTP requests and **are NOT atomic**, every multi-table mutation (sales, returns, adjustments, transfer dispatch/receipt, PO receipts, proposal execution, membership edits) executes inside a **single PostgreSQL PL/pgSQL RPC function (`fn_*`)** invoked via one `supabase.rpc(...)` call carrying the caller's authenticated JWT.
   - Inside each RPC: idempotency check, deterministic lock ordering (`ORDER BY ... FOR UPDATE`), business invariant checks, ledger insert, projection update, and `audit_logs` insert commit or roll back atomically.
6. **Reporting (`src/lib/services/reports.ts` + SQL views/functions)**
   - Aggregates `COMPLETED` sales and `COMPLETED` returns grouped by `organizations.timezone` (`AT TIME ZONE`), computing integer minor-unit `Gross Sales`, `Returns`, and `Net Sales` without ever labeling totals as profit/margin (`DEC-010`).
7. **AI Orchestration & Tools (`src/lib/ai`)**
   - Configured via Vercel AI SDK (`customProvider` adapter in `src/lib/ai/provider.ts`) supporting swappable model providers without coupling to the developer's coding assistant (`DEC-003`).
   - Four bounded agents (`Inventory`, `Procurement`, `Sales Intelligence`, `Coordinator`) run strictly server-side with `stopWhen`/step caps, timeouts, untrusted-data framing, and read-only / proposal-persisting tools that invoke shared Business Services under the caller's session.
8. **Proposal Approval & Execution (`src/lib/services/proposals.ts` + `fn_execute_proposal`)**
   - Strict separation between proposal generation, human review (`approver != requester/editor`), edit invalidation (`payload_version` + `payload_hash`), expiry (`24h`), and atomic execution into `APPROVED` Transfer or `APPROVED` Internal PO documents (`DEC-006`, `DEC-012`).
9. **Audit Records (`audit_logs` + `agent_runs`/`agent_steps`)**
   - Business mutation audit logs write inside the same atomic RPC transaction as the business mutation (`BR-SEC-04`).
   - AI Q&A and degraded provider runs log via `fn_log_agent_run` under caller identity.
10. **Optional Scheduled Jobs (Proposal Expiry Sweep)**
    - MVP requires **no persistent background job queue**. Proposal expiry (`now() > expires_at`) is enforced lazily on every read, approval, and execution query inside PostgreSQL.
    - An optional stateless Vercel Cron route (`GET /api/cron/expire-proposals`, authenticated by `CRON_SECRET` and running a bounded `service_role` RPC `fn_expire_stale_proposals`) may periodically mark stale `PENDING_REVIEW`/`APPROVED` proposals as `EXPIRED` for clean inbox display.

---

## 4. Component Architecture Diagram

```mermaid
flowchart TB
    Browser["Browser Client\n(Next.js Client Components + Tailwind/shadcn)"]
    Proxy["Next.js proxy.ts\n(@supabase/ssr cookie refresh)"]
    RSC["Next.js Server Components\n(Authorized SSR Views)"]
    SA["Server Actions\n(UI Mutations)"]
    RH["Route Handlers (/api/*)\n(AI Stream, Exports, Cron, Health)"]
    Auth["Auth & Scope Guard\n(getUser + Membership + Branches)"]
    Zod["Zod Validation\n& Idempotency Prep"]
    Svc["Modular Business Services\n(Inventory, Sales, Transfers, POs, Reports, Proposals)"]
    AI["Vercel AI SDK Layer\n(4 Bounded Agents + Provider Adapter)"]
    ExtLLM["Configurable LLM Provider\n(External API / Mock in Tests)"]
    DB[("Supabase PostgreSQL\nRLS + Transactional RPCs (fn_*) + Ledger")]
    SupaAuth["Supabase Auth\n(JWT + Sessions)"]

    Browser --> Proxy
    Proxy --> RSC
    Proxy --> SA
    Proxy --> RH

    RSC --> Auth
    SA --> Auth
    RH --> Auth

    Auth --> SupaAuth
    Auth --> DB

    SA --> Zod --> Svc
    RH --> Zod --> Svc
    RH --> AI
    AI --> ExtLLM
    AI -->|"Authorized Tool Calls"| Svc
    Svc -->|"Single RPC w/ User JWT"| DB
```

---

## 5. Authenticated Request Sequence

```mermaid
sequenceDiagram
    actor User as Authenticated User
    participant Browser
    participant Proxy as Next.js proxy.ts
    participant Server as Server Component / Action / Route
    participant SupaAuth as Supabase Auth
    participant PG as PostgreSQL (RLS + Membership)

    User->>Browser: Navigate or trigger operation
    Browser->>Proxy: HTTP request + auth cookies
    Proxy->>SupaAuth: Refresh session token if expiring
    SupaAuth-->>Proxy: Refreshed session cookies
    Proxy->>Server: Forward request with fresh cookies
    Server->>SupaAuth: supabase.auth.getUser() (verified JWT)
    alt Session missing, expired, or revoked
        SupaAuth-->>Server: null / AuthError
        Server-->>Browser: 401 Unauthorized (redirect / re-auth prompt)
    else Valid user
        SupaAuth-->>Server: user_id
        Server->>PG: Resolve active organization_memberships + member_branch_assignments
        alt Inactive membership or role/branch denied
            PG-->>Server: Empty / unauthorized
            Server-->>Browser: 403 Forbidden (zero data leaked)
        else Authorized scope
            PG-->>Server: {organization_id, role, branch_ids}
            Server->>PG: Execute scoped read or transactional RPC as user JWT
            PG-->>Server: Authorized result
            Server-->>Browser: Rendered view / JSON response
        end
    end
```

---

## 6. Atomic Sale Transaction Sequence (`SALE-001`)

```mermaid
sequenceDiagram
    actor Staff as Sales Staff / Manager
    participant UI as Checkout Form
    participant SA as Server Action (recordSale)
    participant RPC as PostgreSQL fn_record_sale
    participant DB as Postgres Tables

    Staff->>UI: Submit items + branch_id (with client idempotency_key)
    UI->>SA: POST action payload
    SA->>SA: Validate session (getUser) + Zod schema + request_hash
    SA->>RPC: Single call: supabase.rpc('fn_record_sale', {...})
    Note over RPC,DB: Single ACID Transaction Begins
    RPC->>DB: Verify active membership + role + branch_id scope
    RPC->>DB: INSERT idempotency_keys ON CONFLICT DO NOTHING
    alt Duplicate key exists
        RPC->>DB: SELECT stored key & compare request_hash
        RPC-->>SA: Return original sale_id (or 409 on hash mismatch)
    else New idempotency key
        RPC->>DB: Lock branch_stock rows ORDER BY product_id ASC FOR UPDATE
        RPC->>DB: Fetch active products & snapshot unit_price_minor
        alt Any product inactive or available_qty < qty
            RPC-->>SA: RAISE / Rollback entire transaction (422 INSUFFICIENT_STOCK)
        else Sufficient stock
            RPC->>DB: Compute line_total_minor & total_minor in BIGINT
            RPC->>DB: INSERT sales (COMPLETED) + sale_items
            RPC->>DB: UPDATE branch_stock SET available_qty = available_qty - qty
            RPC->>DB: INSERT stock_ledger (reason='SALE', available_delta=-qty)
            RPC->>DB: INSERT audit_logs
            RPC->>DB: UPDATE idempotency_keys SET status='COMPLETED', response_body
            Note over RPC,DB: Commit Atomically
            RPC-->>SA: Return {sale_id, total_minor, items}
        end
    end
    SA-->>UI: Revalidate UI & display receipt
```

---

## 7. Proposal → Approval → Execution Sequence (`AI-002`, `APR-001`)

```mermaid
sequenceDiagram
    actor OrgMgr as Org Admin / Procurement Mgr
    actor Reviewer as Separate Approver (!= requester/editor)
    participant App as Next.js App + Coordinator Agent
    participant RPC as PostgreSQL Proposal RPCs

    OrgMgr->>App: Trigger low-stock replenishment analysis
    App->>App: Inventory + Coordinator (+ Procurement) tools read authorized stock
    App->>RPC: fn_create_proposal (type, payload_json, payload_hash, evidence_refs)
    RPC->>RPC: Persist proposals(PENDING_REVIEW, version=1, expires_at=+24h) + proposal_versions(1) + audit_logs
    App-->>OrgMgr: Proposal visible in Daily Review queue

    Reviewer->>App: Review proposal & click Approve
    App->>RPC: fn_review_proposal(proposal_id, 'APPROVED', expected_version=1, expected_hash)
    RPC->>RPC: Verify role, != requested_by & != last_edited_by, not expired, hash matches
    RPC->>RPC: Update proposals(APPROVED, approved_by=Reviewer) + INSERT proposal_approvals + audit_logs

    Reviewer->>App: Click Execute (with idempotency_key)
    App->>RPC: fn_execute_proposal(proposal_id, expected_version=1, expected_hash, idempotency_key)
    Note over RPC: Single ACID Transaction Begins
    RPC->>RPC: Verify session, current role/branch, status='APPROVED', now()<=expires_at, hash match
    RPC->>RPC: Revalidate live preconditions (active SKUs/branches/supplier; if transfer, source available_qty >= qty)
    alt Live preconditions fail
        RPC->>RPC: Rollback doc creation; set status='EXECUTION_FAILED', record proposal_executions(FAILED) + audit
    else Valid preconditions
        RPC->>RPC: Create ONLY internal APPROVED Transfer OR APPROVED Internal PO (source_proposal_id = proposal_id)
        RPC->>RPC: Set proposals(EXECUTED), INSERT proposal_executions(SUCCEEDED) + audit_logs
    end
    RPC-->>App: Return execution result + created document ID
```

---

## 8. Proposed Source-Folder Layout (For Stage 04 Scaffolding)

_(Blueprint only from Stage 03. Stage 04 consolidated top-level navigation to 9 flat shell routes — `/`, `/inventory`, `/transfers`, `/procurement`, `/sales`, `/intelligence`, `/approvals`, `/activity`, `/settings` — plus `/api/health`; reports, proposal actions, and audit views nest under those routes in Stages 05–13.)_

```text
EnterprisePilot/
├── AGENTS.md
├── README.md
├── docs/                                # Stage 01–03 specs & continuity records
├── next.config.ts                       # Minimal config (no unsafe env exposure)
├── proxy.ts                             # @supabase/ssr cookie session refresh
├── supabase/
│   ├── config.toml                      # Supabase CLI config (if local CLI used)
│   ├── migrations/                      # Ordered SQL DDL, RLS policies, RPC functions
│   └── seed.sql                         # Deterministic 2-org, 3-branch synthetic demo seed
├── src/
│   ├── app/
│   │   ├── (auth)/login/                # Login & session error views
│   │   ├── (dashboard)/
│   │   │   ├── layout.tsx               # Authenticated shell + org/branch context
│   │   │   ├── page.tsx                 # Overview & low-stock / daily review summary
│   │   │   ├── inventory/               # Catalog, balances, adjustments, stock ledger
│   │   │   ├── sales/                   # Checkout & sales/returns history
│   │   │   ├── transfers/               # Inter-branch transfer lifecycle
│   │   │   ├── procurement/             # Internal suppliers, internal POs, goods receipts
│   │   │   ├── reports/                 # Gross/Returns/Net sales & branch comparison
│   │   │   ├── intelligence/            # Bounded AI Q&A & replenishment trigger
│   │   │   ├── proposals/               # Proposal queue, editing, approval, execution
│   │   │   ├── audit/                   # Scoped immutable audit log viewer
│   │   │   └── settings/memberships/    # Org Admin branch & membership management
│   │   └── api/
│   │       ├── ai/chat/route.ts         # Streaming bounded AI Q&A endpoint
│   │       ├── ai/proposals/route.ts    # Trigger Coordinator proposal run
│   │       ├── reports/export/route.ts  # Authorized CSV/JSON export download
│   │       └── cron/expire-proposals/route.ts # Optional CRON_SECRET housekeeping
│   ├── components/                      # shadcn/ui primitives & domain client components
│   ├── lib/
│   │   ├── supabase/                    # client.ts, server.ts, admin.ts (cron/seed only)
│   │   ├── auth/                        # context.ts, permissions.ts, guards.ts
│   │   ├── validation/                  # Zod schemas + canonical JSON hash helpers
│   │   ├── money/                       # Integer minor-unit math & currency formatters
│   │   ├── services/                    # Domain services calling single-RPC mutations
│   │   └── ai/
│   │       ├── provider.ts              # Configurable Vercel AI SDK customProvider
│   │       ├── agents/                  # inventory.ts, procurement.ts, sales.ts, coordinator.ts
│   │       └── tools/                   # Permission-scoped read & proposal tools
│   └── types/                           # Generated Supabase DB types + domain DTOs
└── tests/
    ├── unit/                            # Vitest deterministic logic & schema tests
    ├── integration/                     # Vitest DB RLS, concurrency & RPC tests
    ├── ai-evals/                        # Mock & provider AI safety/gap evaluation cases
    └── e2e/                             # Playwright browser & flagship demo tests
```
