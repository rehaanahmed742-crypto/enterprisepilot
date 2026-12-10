export type Json =
  string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export const USER_ROLES = [
  "org_admin",
  "branch_manager",
  "procurement_manager",
  "sales_staff",
  "read_only_analyst",
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const ROLE_LABELS: Record<UserRole, string> = {
  org_admin: "Organization Admin",
  branch_manager: "Branch Manager",
  procurement_manager: "Procurement Manager",
  sales_staff: "Sales Staff",
  read_only_analyst: "Read-Only Analyst",
};

export const STOCK_REASON_CODES = [
  "INITIAL_LOAD",
  "CYCLE_COUNT",
  "DAMAGE_WRITE_OFF",
  "REVERSAL",
] as const;

export type StockReasonCode = (typeof STOCK_REASON_CODES)[number];

export const TRANSFER_STATUSES = [
  "DRAFT",
  "REQUESTED",
  "APPROVED",
  "DISPATCHED",
  "RECEIVED",
  "REJECTED",
  "CANCELLED",
] as const;

export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export const PURCHASE_ORDER_STATUSES = [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "REJECTED",
  "CANCELLED",
] as const;

export type PurchaseOrderStatus = (typeof PURCHASE_ORDER_STATUSES)[number];

export const PROPOSAL_TYPES = ["TRANSFER_PROPOSAL", "INTERNAL_PO_PROPOSAL"] as const;

export type ProposalType = (typeof PROPOSAL_TYPES)[number];

export const PROPOSAL_STATUSES = [
  "PENDING_REVIEW",
  "APPROVED",
  "REJECTED",
  "EXPIRED",
  "EXECUTED",
  "EXECUTION_FAILED",
] as const;

export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export type Database = {
  public: {
    Tables: {
      organizations: {
        Row: {
          id: string;
          name: string;
          slug: string;
          currency_code: string;
          currency_minor_units: number;
          timezone: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          name: string;
          slug: string;
          currency_code: string;
          currency_minor_units?: number;
          timezone: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          name?: string;
          slug?: string;
          currency_code?: string;
          currency_minor_units?: number;
          timezone?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      branches: {
        Row: {
          id: string;
          organization_id: string;
          code: string;
          name: string;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          code: string;
          name: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          code?: string;
          name?: string;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_profiles: {
        Row: {
          id: string;
          email: string;
          full_name: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string;
          full_name?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      organization_memberships: {
        Row: {
          id: string;
          organization_id: string;
          user_id: string;
          role: UserRole;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          user_id: string;
          role: UserRole;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          user_id?: string;
          role?: UserRole;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      member_branch_assignments: {
        Row: {
          id: string;
          organization_id: string;
          membership_id: string;
          branch_id: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          membership_id: string;
          branch_id: string;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          membership_id?: string;
          branch_id?: string;
          created_at?: string;
        };
        Relationships: [];
      };
      audit_logs: {
        Row: {
          id: string;
          organization_id: string;
          branch_id: string | null;
          actor_id: string | null;
          actor_role: string;
          entity_type: string;
          entity_id: string;
          action: string;
          before_state: Json | null;
          after_state: Json | null;
          metadata: Json | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          branch_id?: string | null;
          actor_id?: string | null;
          actor_role: string;
          entity_type: string;
          entity_id: string;
          action: string;
          before_state?: Json | null;
          after_state?: Json | null;
          metadata?: Json | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          branch_id?: string | null;
          actor_id?: string | null;
          actor_role?: string;
          entity_type?: string;
          entity_id?: string;
          action?: string;
          before_state?: Json | null;
          after_state?: Json | null;
          metadata?: Json | null;
          created_at?: string;
        };
        Relationships: [];
      };
      // Inventory & ledger tables (Stage 06+)
      products: {
        Row: {
          id: string;
          organization_id: string;
          sku: string;
          name: string;
          description: string | null;
          category: string | null;
          unit_price_minor: number;
          reorder_threshold: number;
          is_active: boolean;
          archived_at: string | null;
          version: number;
          created_by: string;
          updated_by: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          sku: string;
          name: string;
          description?: string | null;
          category?: string | null;
          unit_price_minor: number;
          reorder_threshold?: number;
          is_active?: boolean;
          archived_at?: string | null;
          version?: number;
          created_by: string;
          updated_by: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          sku?: string;
          name?: string;
          description?: string | null;
          category?: string | null;
          unit_price_minor?: number;
          reorder_threshold?: number;
          is_active?: boolean;
          archived_at?: string | null;
          version?: number;
          created_by?: string;
          updated_by?: string;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      branch_stock: {
        Row: {
          id: string;
          organization_id: string;
          branch_id: string;
          product_id: string;
          available_qty: number;
          in_transit_qty: number;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          branch_id: string;
          product_id: string;
          available_qty?: number;
          in_transit_qty?: number;
          updated_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          branch_id?: string;
          product_id?: string;
          available_qty?: number;
          in_transit_qty?: number;
          updated_at?: string;
        };
        Relationships: [];
      };
      stock_ledger: {
        Row: {
          id: string;
          organization_id: string;
          branch_id: string;
          product_id: string;
          available_delta: number;
          in_transit_delta: number;
          reason_code: string;
          source_type: string;
          source_id: string;
          reverses_ledger_entry_id: string | null;
          actor_id: string;
          notes: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          branch_id: string;
          product_id: string;
          available_delta: number;
          in_transit_delta?: number;
          reason_code: string;
          source_type: string;
          source_id: string;
          reverses_ledger_entry_id?: string | null;
          actor_id: string;
          notes?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          branch_id?: string;
          product_id?: string;
          available_delta?: number;
          in_transit_delta?: number;
          reason_code?: string;
          source_type?: string;
          source_id?: string;
          reverses_ledger_entry_id?: string | null;
          actor_id?: string;
          notes?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      idempotency_keys: {
        Row: {
          id: string;
          organization_id: string;
          operation: string;
          idempotency_key: string;
          actor_id: string;
          request_hash: string;
          status: "IN_PROGRESS" | "COMPLETED";
          response_status: number | null;
          response_body: Json | null;
          created_at: string;
          expires_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          operation: string;
          idempotency_key: string;
          actor_id: string;
          request_hash: string;
          status: "IN_PROGRESS" | "COMPLETED";
          response_status?: number | null;
          response_body?: Json | null;
          created_at?: string;
          expires_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          operation?: string;
          idempotency_key?: string;
          actor_id?: string;
          request_hash?: string;
          status?: "IN_PROGRESS" | "COMPLETED";
          response_status?: number | null;
          response_body?: Json | null;
          created_at?: string;
          expires_at?: string;
        };
        Relationships: [];
      };
      // Sales & returns tables (Stage 07)
      sales: {
        Row: {
          id: string;
          organization_id: string;
          branch_id: string;
          status: "COMPLETED";
          currency_code: string;
          currency_minor_units: number;
          total_minor: number;
          created_by: string;
          idempotency_key: string;
          completed_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          branch_id: string;
          status?: "COMPLETED";
          currency_code: string;
          currency_minor_units: number;
          total_minor: number;
          created_by: string;
          idempotency_key: string;
          completed_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      sale_items: {
        Row: {
          id: string;
          organization_id: string;
          branch_id: string;
          sale_id: string;
          product_id: string;
          quantity: number;
          unit_price_minor: number;
          line_total_minor: number;
        };
        Insert: {
          id?: string;
          organization_id: string;
          branch_id: string;
          sale_id: string;
          product_id: string;
          quantity: number;
          unit_price_minor: number;
          line_total_minor: number;
        };
        Update: never;
        Relationships: [];
      };
      returns: {
        Row: {
          id: string;
          organization_id: string;
          branch_id: string;
          original_sale_id: string;
          status: "COMPLETED";
          total_refund_minor: number;
          reason: string;
          created_by: string;
          idempotency_key: string;
          completed_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          branch_id: string;
          original_sale_id: string;
          status?: "COMPLETED";
          total_refund_minor: number;
          reason: string;
          created_by: string;
          idempotency_key: string;
          completed_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      return_items: {
        Row: {
          id: string;
          organization_id: string;
          return_id: string;
          sale_item_id: string;
          product_id: string;
          quantity: number;
          condition: "RESTOCKABLE" | "NON_RESTOCKABLE";
          unit_price_minor: number;
          refund_amount_minor: number;
        };
        Insert: {
          id?: string;
          organization_id: string;
          return_id: string;
          sale_item_id: string;
          product_id: string;
          quantity: number;
          condition: "RESTOCKABLE" | "NON_RESTOCKABLE";
          unit_price_minor: number;
          refund_amount_minor: number;
        };
        Update: never;
        Relationships: [];
      };
      transfers: {
        Row: {
          id: string;
          organization_id: string;
          source_branch_id: string;
          destination_branch_id: string;
          status: TransferStatus;
          source_proposal_id: string | null;
          created_by: string;
          last_edited_by: string | null;
          approved_by: string | null;
          approved_at: string | null;
          dispatched_by: string | null;
          dispatched_at: string | null;
          received_by: string | null;
          received_at: string | null;
          rejected_by: string | null;
          rejected_at: string | null;
          rejection_reason: string | null;
          cancelled_by: string | null;
          cancelled_at: string | null;
          cancellation_reason: string | null;
          version: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          source_branch_id: string;
          destination_branch_id: string;
          status: TransferStatus;
          source_proposal_id?: string | null;
          created_by: string;
          last_edited_by?: string | null;
          approved_by?: string | null;
          approved_at?: string | null;
          dispatched_by?: string | null;
          dispatched_at?: string | null;
          received_by?: string | null;
          received_at?: string | null;
          rejected_by?: string | null;
          rejected_at?: string | null;
          rejection_reason?: string | null;
          cancelled_by?: string | null;
          cancelled_at?: string | null;
          cancellation_reason?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      transfer_items: {
        Row: {
          id: string;
          organization_id: string;
          transfer_id: string;
          product_id: string;
          quantity: number;
        };
        Insert: {
          id?: string;
          organization_id: string;
          transfer_id: string;
          product_id: string;
          quantity: number;
        };
        Update: never;
        Relationships: [];
      };
      suppliers: {
        Row: {
          id: string;
          organization_id: string;
          code: string;
          name: string;
          lead_time_days: number;
          contact_notes: string | null;
          is_internal_simulated: boolean;
          is_active: boolean;
          archived_at: string | null;
          created_by: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          code: string;
          name: string;
          lead_time_days?: number;
          contact_notes?: string | null;
          is_internal_simulated?: boolean;
          is_active?: boolean;
          archived_at?: string | null;
          created_by: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      supplier_products: {
        Row: {
          id: string;
          organization_id: string;
          supplier_id: string;
          product_id: string;
          default_unit_cost_minor: number;
          is_preferred: boolean;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          supplier_id: string;
          product_id: string;
          default_unit_cost_minor: number;
          is_preferred?: boolean;
          is_active?: boolean;
          created_at?: string;
          updated_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      purchase_orders: {
        Row: {
          id: string;
          organization_id: string;
          supplier_id: string;
          destination_branch_id: string;
          status: PurchaseOrderStatus;
          is_internal_only: boolean;
          currency_code: string;
          currency_minor_units: number;
          total_minor: number;
          source_proposal_id: string | null;
          created_by: string;
          last_edited_by: string | null;
          approved_by: string | null;
          approved_at: string | null;
          rejected_by: string | null;
          rejected_at: string | null;
          rejection_reason: string | null;
          cancelled_by: string | null;
          cancelled_at: string | null;
          cancellation_reason: string | null;
          version: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          supplier_id: string;
          destination_branch_id: string;
          status: PurchaseOrderStatus;
          is_internal_only?: boolean;
          currency_code: string;
          currency_minor_units: number;
          total_minor: number;
          source_proposal_id?: string | null;
          created_by: string;
          last_edited_by?: string | null;
          approved_by?: string | null;
          approved_at?: string | null;
          rejected_by?: string | null;
          rejected_at?: string | null;
          rejection_reason?: string | null;
          cancelled_by?: string | null;
          cancelled_at?: string | null;
          cancellation_reason?: string | null;
          version?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      purchase_order_items: {
        Row: {
          id: string;
          organization_id: string;
          purchase_order_id: string;
          product_id: string;
          ordered_qty: number;
          received_qty: number;
          unit_cost_minor: number;
          line_total_minor: number;
        };
        Insert: {
          id?: string;
          organization_id: string;
          purchase_order_id: string;
          product_id: string;
          ordered_qty: number;
          received_qty?: number;
          unit_cost_minor: number;
          line_total_minor: number;
        };
        Update: never;
        Relationships: [];
      };
      goods_receipts: {
        Row: {
          id: string;
          organization_id: string;
          purchase_order_id: string;
          destination_branch_id: string;
          received_by: string;
          idempotency_key: string;
          notes: string | null;
          received_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          purchase_order_id: string;
          destination_branch_id: string;
          received_by: string;
          idempotency_key: string;
          notes?: string | null;
          received_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      goods_receipt_items: {
        Row: {
          id: string;
          organization_id: string;
          goods_receipt_id: string;
          purchase_order_item_id: string;
          product_id: string;
          received_qty: number;
        };
        Insert: {
          id?: string;
          organization_id: string;
          goods_receipt_id: string;
          purchase_order_item_id: string;
          product_id: string;
          received_qty: number;
        };
        Update: never;
        Relationships: [];
      };
      agent_runs: {
        Row: {
          id: string;
          organization_id: string;
          initiated_by: string;
          agent_name: string;
          run_kind: string;
          model_provider: string;
          model_id: string;
          status: string;
          input_summary: string;
          output_summary: string | null;
          prompt_tokens: number | null;
          completion_tokens: number | null;
          duration_ms: number | null;
          error_code: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          initiated_by: string;
          agent_name: string;
          run_kind: string;
          model_provider: string;
          model_id: string;
          status: string;
          input_summary: string;
          output_summary?: string | null;
          prompt_tokens?: number | null;
          completion_tokens?: number | null;
          duration_ms?: number | null;
          error_code?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          organization_id?: string;
          initiated_by?: string;
          agent_name?: string;
          run_kind?: string;
          model_provider?: string;
          model_id?: string;
          status?: string;
          input_summary?: string;
          output_summary?: string | null;
          prompt_tokens?: number | null;
          completion_tokens?: number | null;
          duration_ms?: number | null;
          error_code?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
      proposals: {
        Row: {
          id: string;
          organization_id: string;
          proposal_type: ProposalType;
          target_branch_id: string;
          source_branch_id: string | null;
          status: ProposalStatus;
          current_version: number;
          current_payload_hash: string;
          agent_run_id: string | null;
          requested_by: string;
          last_edited_by: string | null;
          approved_by: string | null;
          approved_at: string | null;
          rejected_by: string | null;
          rejected_at: string | null;
          rejection_reason: string | null;
          failure_reason: string | null;
          expires_at: string;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          proposal_type: ProposalType;
          target_branch_id: string;
          source_branch_id?: string | null;
          status: ProposalStatus;
          current_version?: number;
          current_payload_hash: string;
          agent_run_id?: string | null;
          requested_by: string;
          last_edited_by?: string | null;
          approved_by?: string | null;
          approved_at?: string | null;
          rejected_by?: string | null;
          rejected_at?: string | null;
          rejection_reason?: string | null;
          failure_reason?: string | null;
          expires_at: string;
          created_at?: string;
          updated_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      proposal_versions: {
        Row: {
          id: string;
          organization_id: string;
          proposal_id: string;
          version_number: number;
          payload_json: Json;
          payload_hash: string;
          rationale_summary: string;
          evidence_refs: Json;
          edited_by: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          proposal_id: string;
          version_number: number;
          payload_json: Json;
          payload_hash: string;
          rationale_summary: string;
          evidence_refs?: Json;
          edited_by: string;
          created_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      proposal_approvals: {
        Row: {
          id: string;
          organization_id: string;
          proposal_id: string;
          version_number: number;
          payload_hash: string;
          decision: "APPROVED" | "REJECTED";
          decided_by: string;
          reason: string | null;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          proposal_id: string;
          version_number: number;
          payload_hash: string;
          decision: "APPROVED" | "REJECTED";
          decided_by: string;
          reason?: string | null;
          created_at?: string;
        };
        Update: never;
        Relationships: [];
      };
      proposal_executions: {
        Row: {
          id: string;
          organization_id: string;
          proposal_id: string;
          version_number: number;
          payload_hash: string;
          executed_by: string;
          status: "SUCCEEDED" | "FAILED";
          created_document_type: "TRANSFER" | "PURCHASE_ORDER" | null;
          created_document_id: string | null;
          failure_reason: string | null;
          idempotency_key: string;
          created_at: string;
        };
        Insert: {
          id?: string;
          organization_id: string;
          proposal_id: string;
          version_number: number;
          payload_hash: string;
          executed_by: string;
          status: "SUCCEEDED" | "FAILED";
          created_document_type?: "TRANSFER" | "PURCHASE_ORDER" | null;
          created_document_id?: string | null;
          failure_reason?: string | null;
          idempotency_key: string;
          created_at?: string;
        };
        Update: never;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      fn_log_agent_run: {
        Args: {
          p_agent_name: string;
          p_run_kind: string;
          p_model_provider: string;
          p_model_id: string;
          p_status: string;
          p_input_summary: string;
          p_output_summary: string | null;
          p_prompt_tokens: number | null;
          p_completion_tokens: number | null;
          p_duration_ms: number;
          p_error_code: string | null;
          p_steps: Json;
        };
        Returns: Json;
      };
      fn_create_proposal: {
        Args: {
          p_proposal_type: string;
          p_target_branch_id: string;
          p_source_branch_id: string | null;
          p_payload: Json;
          p_rationale: string;
          p_evidence: Json;
          p_agent_run_id: string | null;
          p_idempotency_key: string | null;
        };
        Returns: Json;
      };
      fn_edit_proposal: {
        Args: {
          p_proposal_id: string;
          p_expected_version: number;
          p_payload: Json;
          p_rationale: string;
          p_evidence: Json;
        };
        Returns: Json;
      };
      fn_approve_proposal: {
        Args: {
          p_proposal_id: string;
          p_version: number;
          p_payload_hash: string;
          p_decision: boolean;
          p_reason: string;
        };
        Returns: Json;
      };
      fn_execute_proposal: {
        Args: {
          p_proposal_id: string;
          p_version: number;
          p_payload_hash: string;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      fn_expire_stale_proposals: {
        Args: Record<string, never>;
        Returns: Json;
      };
      fn_low_stock_summary: {
        Args: { p_branch_id: string | null };
        Returns: Json;
      };
      fn_sales_summary: {
        Args: { p_from: string; p_to: string; p_branch_id: string | null };
        Returns: Json;
      };
      fn_best_sellers: {
        Args: {
          p_from: string;
          p_to: string;
          p_branch_id: string | null;
          p_limit: number;
        };
        Returns: Json;
      };
      fn_pending_operations: {
        Args: Record<string, never>;
        Returns: Json;
      };
      fn_branch_comparison: {
        Args: { p_from: string; p_to: string };
        Returns: Json;
      };
      fn_daily_sales_trend: {
        Args: { p_from: string; p_to: string; p_branch_id: string | null };
        Returns: Json;
      };
      fn_manage_membership: {
        Args: {
          p_target_user_id: string;
          p_role: UserRole;
          p_branch_ids: string[];
          p_is_active: boolean;
        };
        Returns: Json;
      };
      fn_upsert_branch: {
        Args: {
          p_branch_id: string | null;
          p_code: string;
          p_name: string;
          p_is_active: boolean;
        };
        Returns: Json;
      };
      fn_upsert_product: {
        Args: {
          p_product_id: string | null;
          p_sku: string;
          p_name: string;
          p_description: string | null;
          p_category: string | null;
          p_unit_price_minor: number;
          p_reorder_threshold: number;
          p_is_active: boolean;
          p_expected_version: number | null;
        };
        Returns: Json;
      };
      fn_record_stock_movement: {
        Args: {
          p_branch_id: string;
          p_product_id: string;
          p_delta: number;
          p_reason_code: StockReasonCode;
          p_source_id: string;
          p_idempotency_key: string;
          p_notes: string | null;
        };
        Returns: Json;
      };
      fn_record_sale: {
        Args: {
          p_branch_id: string;
          p_items: Json;
          p_idempotency_key: string;
          p_notes: string | null;
        };
        Returns: Json;
      };
      fn_record_return: {
        Args: {
          p_branch_id: string;
          p_original_sale_id: string;
          p_items: Json;
          p_reason: string;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      fn_upsert_supplier: {
        Args: {
          p_supplier_id: string | null;
          p_code: string;
          p_name: string;
          p_lead_time_days: number;
          p_contact_notes: string | null;
          p_is_active: boolean;
        };
        Returns: Json;
      };
      fn_upsert_supplier_product: {
        Args: {
          p_supplier_id: string;
          p_product_id: string;
          p_default_unit_cost_minor: number;
          p_is_preferred: boolean;
          p_is_active: boolean;
        };
        Returns: Json;
      };
      fn_create_purchase_order: {
        Args: {
          p_supplier_id: string;
          p_destination_branch_id: string;
          p_items: Json;
        };
        Returns: Json;
      };
      fn_submit_purchase_order: {
        Args: { p_purchase_order_id: string };
        Returns: Json;
      };
      fn_approve_purchase_order: {
        Args: {
          p_purchase_order_id: string;
          p_decision: boolean;
          p_reason: string;
        };
        Returns: Json;
      };
      fn_cancel_purchase_order: {
        Args: { p_purchase_order_id: string; p_reason: string };
        Returns: Json;
      };
      fn_record_goods_receipt: {
        Args: {
          p_purchase_order_id: string;
          p_items: Json;
          p_notes: string;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      fn_create_transfer: {
        Args: {
          p_source_branch_id: string;
          p_destination_branch_id: string;
          p_items: Json;
        };
        Returns: Json;
      };
      fn_submit_transfer: {
        Args: {
          p_transfer_id: string;
        };
        Returns: Json;
      };
      fn_approve_transfer: {
        Args: {
          p_transfer_id: string;
          p_decision: boolean;
          p_reason: string;
        };
        Returns: Json;
      };
      fn_cancel_transfer: {
        Args: {
          p_transfer_id: string;
          p_reason: string;
        };
        Returns: Json;
      };
      fn_dispatch_transfer: {
        Args: {
          p_transfer_id: string;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
      fn_receive_transfer: {
        Args: {
          p_transfer_id: string;
          p_idempotency_key: string;
        };
        Returns: Json;
      };
    };
  };
};

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  currencyCode: string;
  currencyMinorUnits: number;
  timezone: string;
}

export interface BranchSummary {
  id: string;
  organizationId: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface AuthorizedUser {
  id: string;
  email: string;
  fullName: string;
}

export interface AuthorizedContext {
  user: AuthorizedUser;
  organization: OrganizationSummary;
  membershipId: string;
  role: UserRole;
  assignedBranchIds: string[];
  eligibleBranches: BranchSummary[];
  activeBranchId: string; // either a branch UUID or "all"
  canSelectAllBranches: boolean;
}

export type ActionErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "STALE_STATE"
  | "IDEMPOTENCY_CONFLICT"
  | "INVALID_STATE"
  | "PROPOSAL_EXPIRED"
  | "INSUFFICIENT_STOCK"
  | "OVER_RETURN"
  | "OVER_RECEIPT"
  | "PRECONDITION_FAILED"
  | "SELF_APPROVAL_FORBIDDEN"
  | "AI_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface ActionError {
  code: ActionErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: ActionError };
