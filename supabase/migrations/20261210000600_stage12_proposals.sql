-- Stage 12: Persistent proposals, immutable version/approval/execution history,
-- agent run logging, and stateless expiry (DEC-012, DEC-016, BR-AI-04..08).

CREATE TABLE public.agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  initiated_by uuid NOT NULL REFERENCES public.user_profiles(id),
  agent_name text NOT NULL CHECK (agent_name IN ('inventory','procurement','sales_intelligence','coordinator')),
  run_kind text NOT NULL CHECK (run_kind IN ('QA','PROPOSAL_GENERATION')),
  model_provider text NOT NULL,
  model_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('COMPLETED','FAILED','DEGRADED_PROVIDER_UNAVAILABLE')),
  input_summary text NOT NULL,
  output_summary text NULL,
  prompt_tokens integer NULL CHECK (prompt_tokens >= 0),
  completion_tokens integer NULL CHECK (completion_tokens >= 0),
  duration_ms integer NULL CHECK (duration_ms >= 0),
  error_code text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);
CREATE INDEX idx_agent_runs_org_time ON public.agent_runs (organization_id, created_at DESC);
CREATE TRIGGER trg_agent_runs_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.agent_runs
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

CREATE TABLE public.agent_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  agent_run_id uuid NOT NULL,
  step_number integer NOT NULL CHECK (step_number >= 1),
  agent_name text NOT NULL,
  tool_name text NULL,
  tool_args_redacted jsonb NULL,
  tool_result_summary jsonb NULL,
  evidence_refs jsonb NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, agent_run_id) REFERENCES public.agent_runs(organization_id, id) ON DELETE CASCADE,
  UNIQUE (organization_id, id),
  UNIQUE (agent_run_id, step_number)
);
CREATE TRIGGER trg_agent_steps_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.agent_steps
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

CREATE TABLE public.proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  proposal_type text NOT NULL CHECK (proposal_type IN ('TRANSFER_PROPOSAL','INTERNAL_PO_PROPOSAL')),
  target_branch_id uuid NOT NULL,
  source_branch_id uuid NULL,
  status text NOT NULL CHECK (status IN (
    'PENDING_REVIEW','APPROVED','REJECTED','EXPIRED','EXECUTED','EXECUTION_FAILED'
  )),
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  current_payload_hash char(64) NOT NULL,
  agent_run_id uuid NULL,
  requested_by uuid NOT NULL REFERENCES public.user_profiles(id),
  last_edited_by uuid NULL REFERENCES public.user_profiles(id),
  approved_by uuid NULL REFERENCES public.user_profiles(id),
  approved_at timestamptz NULL,
  rejected_by uuid NULL REFERENCES public.user_profiles(id),
  rejected_at timestamptz NULL,
  rejection_reason text NULL,
  failure_reason text NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, target_branch_id) REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, source_branch_id) REFERENCES public.branches(organization_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, agent_run_id) REFERENCES public.agent_runs(organization_id, id) ON DELETE SET NULL,
  CHECK (
    (proposal_type = 'TRANSFER_PROPOSAL' AND source_branch_id IS NOT NULL AND source_branch_id <> target_branch_id)
    OR (proposal_type = 'INTERNAL_PO_PROPOSAL' AND source_branch_id IS NULL)
  ),
  CHECK (approved_by IS NULL OR (
    approved_by <> requested_by AND (last_edited_by IS NULL OR approved_by <> last_edited_by)
  )),
  UNIQUE (organization_id, id)
);
CREATE INDEX idx_proposals_org_status_exp
  ON public.proposals (organization_id, status, expires_at);
CREATE TRIGGER trg_proposals_updated_at
  BEFORE UPDATE ON public.proposals FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.proposal_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  payload_json jsonb NOT NULL,
  payload_hash char(64) NOT NULL,
  rationale_summary text NOT NULL CHECK (char_length(btrim(rationale_summary)) > 0),
  evidence_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  edited_by uuid NOT NULL REFERENCES public.user_profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, proposal_id) REFERENCES public.proposals(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, proposal_id, version_number)
);
CREATE TRIGGER trg_proposal_versions_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.proposal_versions
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

CREATE TABLE public.proposal_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  payload_hash char(64) NOT NULL,
  decision text NOT NULL CHECK (decision IN ('APPROVED','REJECTED')),
  decided_by uuid NOT NULL REFERENCES public.user_profiles(id),
  reason text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, proposal_id, version_number)
    REFERENCES public.proposal_versions(organization_id, proposal_id, version_number) ON DELETE RESTRICT,
  UNIQUE (organization_id, id)
);
CREATE TRIGGER trg_proposal_approvals_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.proposal_approvals
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

CREATE TABLE public.proposal_executions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  payload_hash char(64) NOT NULL,
  executed_by uuid NOT NULL REFERENCES public.user_profiles(id),
  status text NOT NULL CHECK (status IN ('SUCCEEDED','FAILED')),
  created_document_type text NULL CHECK (created_document_type IN ('TRANSFER','PURCHASE_ORDER')),
  created_document_id uuid NULL,
  failure_reason text NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, proposal_id, version_number)
    REFERENCES public.proposal_versions(organization_id, proposal_id, version_number) ON DELETE RESTRICT,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, idempotency_key)
);
CREATE UNIQUE INDEX idx_proposal_exec_one_success
  ON public.proposal_executions (organization_id, proposal_id) WHERE status = 'SUCCEEDED';
CREATE TRIGGER trg_proposal_executions_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.proposal_executions
  FOR EACH STATEMENT EXECUTE FUNCTION private.prevent_immutable_mutation();

-- Now that proposals exists, enforce the deferred provenance FK on transfers/POs.
ALTER TABLE public.transfers
  ADD CONSTRAINT fk_transfers_source_proposal
  FOREIGN KEY (organization_id, source_proposal_id)
  REFERENCES public.proposals(organization_id, id) ON DELETE RESTRICT;
ALTER TABLE public.purchase_orders
  ADD CONSTRAINT fk_purchase_orders_source_proposal
  FOREIGN KEY (organization_id, source_proposal_id)
  REFERENCES public.proposals(organization_id, id) ON DELETE RESTRICT;

REVOKE ALL ON TABLE public.agent_runs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_steps FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.proposals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.proposal_versions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.proposal_approvals FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.proposal_executions FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.agent_runs TO authenticated;
GRANT SELECT ON TABLE public.agent_steps TO authenticated;
GRANT SELECT ON TABLE public.proposals TO authenticated;
GRANT SELECT ON TABLE public.proposal_versions TO authenticated;
GRANT SELECT ON TABLE public.proposal_approvals TO authenticated;
GRANT SELECT ON TABLE public.proposal_executions TO authenticated;

GRANT SELECT, INSERT ON TABLE public.agent_runs TO service_role;
GRANT SELECT, INSERT ON TABLE public.agent_steps TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.proposals TO service_role;
GRANT SELECT, INSERT ON TABLE public.proposal_versions TO service_role;
GRANT SELECT, INSERT ON TABLE public.proposal_approvals TO service_role;
GRANT SELECT, INSERT ON TABLE public.proposal_executions TO service_role;

ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs FORCE ROW LEVEL SECURITY;
ALTER TABLE public.agent_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_steps FORCE ROW LEVEL SECURITY;
ALTER TABLE public.proposals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposals FORCE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_versions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_approvals FORCE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.proposal_executions FORCE ROW LEVEL SECURITY;

CREATE POLICY agent_runs_select_scoped ON public.agent_runs
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = agent_runs.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR (cm.role IN ('branch_manager','sales_staff') AND agent_runs.initiated_by = auth.uid())
        )
    )
  );

CREATE POLICY agent_steps_select_scoped ON public.agent_steps
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.agent_runs ar
      WHERE ar.organization_id = agent_steps.organization_id
        AND ar.id = agent_steps.agent_run_id
    )
  );

CREATE POLICY proposals_select_scoped ON public.proposals
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = proposals.organization_id
        AND (
          cm.role IN ('org_admin','procurement_manager','read_only_analyst')
          OR (cm.role = 'branch_manager' AND (
            private.has_branch_access(proposals.organization_id, proposals.target_branch_id)
            OR (proposals.source_branch_id IS NOT NULL
                AND private.has_branch_access(proposals.organization_id, proposals.source_branch_id))
          ))
        )
    )
  );

CREATE POLICY versions_select_scoped ON public.proposal_versions
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.proposals p
      WHERE p.organization_id = proposal_versions.organization_id
        AND p.id = proposal_versions.proposal_id
    )
  );

CREATE POLICY approvals_select_scoped ON public.proposal_approvals
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.proposals p
      WHERE p.organization_id = proposal_approvals.organization_id
        AND p.id = proposal_approvals.proposal_id
    )
  );

CREATE POLICY executions_select_scoped ON public.proposal_executions
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM public.proposals p
      WHERE p.organization_id = proposal_executions.organization_id
        AND p.id = proposal_executions.proposal_id
    )
  );

-- Extend branch-manager audit log visibility to cover proposals referencing their branch.
DROP POLICY IF EXISTS audit_logs_select_scoped ON public.audit_logs;
CREATE POLICY audit_logs_select_scoped ON public.audit_logs
  FOR SELECT TO authenticated USING (
    EXISTS (
      SELECT 1 FROM private.current_membership() cm
      WHERE cm.organization_id = audit_logs.organization_id
        AND (
          cm.role IN ('org_admin', 'read_only_analyst')
          OR (
            cm.role = 'procurement_manager'
            AND audit_logs.entity_type IN (
              'product','branch_stock','stock_ledger',
              'supplier','supplier_product','purchase_order','goods_receipt',
              'transfer','proposal','agent_run'
            )
          )
          OR (
            cm.role = 'branch_manager'
            AND (
              (
                audit_logs.branch_id IS NOT NULL
                AND private.has_branch_access(audit_logs.organization_id, audit_logs.branch_id)
              )
              OR (
                audit_logs.entity_type = 'transfer'
                AND EXISTS (
                  SELECT 1 FROM public.transfers t
                  WHERE t.organization_id = audit_logs.organization_id
                    AND t.id = audit_logs.entity_id
                    AND (
                      private.has_branch_access(t.organization_id, t.source_branch_id)
                      OR private.has_branch_access(t.organization_id, t.destination_branch_id)
                    )
                )
              )
              OR (
                audit_logs.entity_type = 'proposal'
                AND EXISTS (
                  SELECT 1 FROM public.proposals p
                  WHERE p.organization_id = audit_logs.organization_id
                    AND p.id = audit_logs.entity_id
                    AND (
                      private.has_branch_access(p.organization_id, p.target_branch_id)
                      OR (
                        p.source_branch_id IS NOT NULL
                        AND private.has_branch_access(p.organization_id, p.source_branch_id)
                      )
                    )
                )
              )
            )
          )
        )
    )
  );

-- Authenticated SECURITY DEFINER helper to persist agent_runs + agent_steps + audit log.
CREATE OR REPLACE FUNCTION public.fn_log_agent_run(
  p_agent_name text,
  p_run_kind text,
  p_model_provider text,
  p_model_id text,
  p_status text,
  p_input_summary text,
  p_output_summary text,
  p_prompt_tokens integer,
  p_completion_tokens integer,
  p_duration_ms integer,
  p_error_code text,
  p_steps jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_run_id uuid;
  v_step record;
  v_step_num integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.' USING ERRCODE = '28000';
  END IF;
  SELECT om.organization_id, om.role INTO v_org, v_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_uid AND om.is_active = true
  LIMIT 1;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Active membership required.' USING ERRCODE = '42501';
  END IF;
  IF p_agent_name IS NULL OR p_agent_name NOT IN ('inventory','procurement','sales_intelligence','coordinator') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Unsupported agent name.' USING ERRCODE = '22023';
  END IF;
  IF p_run_kind IS NULL OR p_run_kind NOT IN ('QA','PROPOSAL_GENERATION') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Unsupported agent run kind.' USING ERRCODE = '22023';
  END IF;
  IF p_run_kind = 'PROPOSAL_GENERATION' AND v_role NOT IN ('org_admin','procurement_manager') THEN
    RAISE EXCEPTION 'FORBIDDEN: Only organization admins or procurement managers may generate proposals.' USING ERRCODE = '42501';
  END IF;
  IF v_role NOT IN ('org_admin','procurement_manager','branch_manager','read_only_analyst','sales_staff') THEN
    RAISE EXCEPTION 'FORBIDDEN: Role is not permitted to invoke AI agents.' USING ERRCODE = '42501';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('COMPLETED','FAILED','DEGRADED_PROVIDER_UNAVAILABLE') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Unsupported agent run status.' USING ERRCODE = '22023';
  END IF;
  IF p_input_summary IS NULL OR pg_catalog.btrim(p_input_summary) = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Input summary is required.' USING ERRCODE = '22023';
  END IF;
  IF (p_prompt_tokens IS NOT NULL AND p_prompt_tokens < 0)
     OR (p_completion_tokens IS NOT NULL AND p_completion_tokens < 0)
     OR (p_duration_ms IS NOT NULL AND p_duration_ms < 0) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Token and duration metrics must be non-negative.' USING ERRCODE = '22023';
  END IF;
  IF p_steps IS NOT NULL AND (
       pg_catalog.jsonb_typeof(p_steps) <> 'array'
       OR pg_catalog.jsonb_array_length(p_steps) > 100
     ) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Agent steps must be a JSON array of 100 items or fewer.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.agent_runs (
    organization_id, initiated_by, agent_name, run_kind, model_provider, model_id,
    status, input_summary, output_summary, prompt_tokens, completion_tokens,
    duration_ms, error_code
  )
  VALUES (
    v_org, v_uid, p_agent_name, p_run_kind,
    COALESCE(NULLIF(pg_catalog.btrim(p_model_provider), ''), 'unconfigured'),
    COALESCE(NULLIF(pg_catalog.btrim(p_model_id), ''), 'none'),
    p_status,
    pg_catalog.left(pg_catalog.btrim(p_input_summary), 2000),
    CASE WHEN p_output_summary IS NULL THEN NULL ELSE pg_catalog.left(p_output_summary, 4000) END,
    p_prompt_tokens, p_completion_tokens, p_duration_ms,
    CASE WHEN p_error_code IS NULL THEN NULL ELSE pg_catalog.left(pg_catalog.btrim(p_error_code), 120) END
  )
  RETURNING id INTO v_run_id;

  IF p_steps IS NOT NULL AND pg_catalog.jsonb_array_length(p_steps) > 0 THEN
    FOR v_step IN
      SELECT val, ord
      FROM pg_catalog.jsonb_array_elements(p_steps) WITH ORDINALITY AS s(val, ord)
    LOOP
      IF pg_catalog.jsonb_typeof(v_step.val) <> 'object' THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: Each agent step must be a JSON object.' USING ERRCODE = '22023';
      END IF;
      BEGIN
        v_step_num := COALESCE(NULLIF(v_step.val ->> 'stepNumber', '')::integer, v_step.ord::integer);
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: Invalid stepNumber in agent steps.' USING ERRCODE = '22023';
      END;
      IF v_step_num < 1 THEN
        RAISE EXCEPTION 'VALIDATION_ERROR: stepNumber must be >= 1.' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.agent_steps (
        organization_id, agent_run_id, step_number, agent_name, tool_name,
        tool_args_redacted, tool_result_summary, evidence_refs, status
      )
      VALUES (
        v_org,
        v_run_id,
        v_step_num,
        COALESCE(NULLIF(pg_catalog.btrim(v_step.val ->> 'agentName'), ''), p_agent_name),
        NULLIF(pg_catalog.btrim(v_step.val ->> 'toolName'), ''),
        v_step.val -> 'toolArgsRedacted',
        v_step.val -> 'toolResultSummary',
        v_step.val -> 'evidenceRefs',
        COALESCE(NULLIF(pg_catalog.btrim(v_step.val ->> 'status'), ''), 'COMPLETED')
      );
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, after_state, metadata
  )
  VALUES (
    v_org, NULL, v_uid, v_role, 'agent_run', v_run_id,
    'agent.run_completed',
    pg_catalog.jsonb_build_object(
      'agentName', p_agent_name,
      'runKind', p_run_kind,
      'status', p_status,
      'modelProvider', COALESCE(NULLIF(pg_catalog.btrim(p_model_provider), ''), 'unconfigured'),
      'modelId', COALESCE(NULLIF(pg_catalog.btrim(p_model_id), ''), 'none')
    ),
    pg_catalog.jsonb_build_object(
      'promptTokens', p_prompt_tokens,
      'completionTokens', p_completion_tokens,
      'durationMs', p_duration_ms,
      'errorCode', p_error_code
    )
  );

  RETURN pg_catalog.jsonb_build_object('agentRunId', v_run_id);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_log_agent_run(text, text, text, text, text, text, text, integer, integer, integer, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_log_agent_run(text, text, text, text, text, text, text, integer, integer, integer, text, jsonb)
  TO authenticated;

-- Lazy expiry check (DEC-016): scoped strictly to the caller's organization and audited.
CREATE OR REPLACE FUNCTION public.fn_expire_stale_proposals()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.' USING ERRCODE = '28000';
  END IF;
  SELECT om.organization_id, om.role INTO v_org, v_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_uid AND om.is_active = true
  LIMIT 1;
  IF v_org IS NULL OR v_role = 'sales_staff' THEN
    RAISE EXCEPTION 'FORBIDDEN: Proposal expiry sweep requires an authorized role.' USING ERRCODE = '42501';
  END IF;

  WITH targets AS (
    SELECT id, status AS prev_status, target_branch_id
    FROM public.proposals
    WHERE organization_id = v_org
      AND status IN ('PENDING_REVIEW','APPROVED','EXECUTION_FAILED')
      AND expires_at <= pg_catalog.now()
    ORDER BY id ASC
    FOR UPDATE SKIP LOCKED
  ),
  expired AS (
    UPDATE public.proposals p
    SET status = 'EXPIRED', updated_at = pg_catalog.now()
    FROM targets t
    WHERE p.id = t.id
    RETURNING p.id, t.target_branch_id, t.prev_status
  ),
  logged AS (
    INSERT INTO public.audit_logs (
      organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
      action, before_state, after_state, metadata
    )
    SELECT
      v_org,
      e.target_branch_id,
      v_uid,
      v_role,
      'proposal',
      e.id,
      'proposal.expired',
      pg_catalog.jsonb_build_object('status', e.prev_status),
      pg_catalog.jsonb_build_object('status', 'EXPIRED'),
      pg_catalog.jsonb_build_object('trigger', 'lazy_read')
    FROM expired e
    RETURNING 1
  )
  SELECT pg_catalog.count(*)::integer INTO v_count FROM logged;

  RETURN COALESCE(v_count, 0);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_expire_stale_proposals() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_expire_stale_proposals() TO authenticated;

-- Scheduled expiry sweep across all organizations (service_role only, audited as system).
CREATE OR REPLACE FUNCTION public.fn_expire_stale_proposals_cron()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count integer;
BEGIN
  WITH targets AS (
    SELECT id, organization_id, target_branch_id, status AS prev_status
    FROM public.proposals
    WHERE status IN ('PENDING_REVIEW','APPROVED','EXECUTION_FAILED')
      AND expires_at <= pg_catalog.now()
    ORDER BY id ASC
    FOR UPDATE SKIP LOCKED
  ),
  expired AS (
    UPDATE public.proposals p
    SET status = 'EXPIRED', updated_at = pg_catalog.now()
    FROM targets t
    WHERE p.id = t.id
    RETURNING p.id, t.organization_id, t.target_branch_id, t.prev_status
  ),
  logged AS (
    INSERT INTO public.audit_logs (
      organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
      action, before_state, after_state, metadata
    )
    SELECT
      e.organization_id,
      e.target_branch_id,
      NULL,
      'system',
      'proposal',
      e.id,
      'proposal.expired',
      pg_catalog.jsonb_build_object('status', e.prev_status),
      pg_catalog.jsonb_build_object('status', 'EXPIRED'),
      pg_catalog.jsonb_build_object('trigger', 'cron')
    FROM expired e
    RETURNING 1
  )
  SELECT pg_catalog.count(*)::integer INTO v_count FROM logged;

  RETURN COALESCE(v_count, 0);
END;
$$;
REVOKE ALL ON FUNCTION public.fn_expire_stale_proposals_cron() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_expire_stale_proposals_cron() TO service_role;

-- Approval binds to the exact reviewed version and payload hash; no self-approval.
CREATE OR REPLACE FUNCTION public.fn_approve_proposal(
  p_proposal_id uuid,
  p_version integer,
  p_payload_hash text,
  p_decision boolean,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_org uuid;
  v_role text;
  v_proposal public.proposals%ROWTYPE;
  v_version public.proposal_versions%ROWTYPE;
  v_new_status text;
  v_prev_status text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Active session required.' USING ERRCODE = '28000';
  END IF;
  SELECT om.organization_id, om.role INTO v_org, v_role
  FROM public.organization_memberships om
  WHERE om.user_id = v_uid AND om.is_active = true LIMIT 1;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'FORBIDDEN: Active membership required.' USING ERRCODE = '42501';
  END IF;
  IF p_decision IS NULL THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Decision is required.' USING ERRCODE = '22023';
  END IF;
  IF p_version IS NULL OR p_version < 1 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Reviewed version is required.' USING ERRCODE = '22023';
  END IF;
  IF p_payload_hash IS NULL OR pg_catalog.btrim(p_payload_hash) = '' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Reviewed payload hash is required.' USING ERRCODE = '22023';
  END IF;
  IF p_decision = false AND (p_reason IS NULL OR pg_catalog.btrim(p_reason) = '') THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: A rejection reason is required.' USING ERRCODE = '22023';
  END IF;
  IF p_reason IS NOT NULL AND pg_catalog.char_length(pg_catalog.btrim(p_reason)) > 1000 THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Reason exceeds maximum length (1000 chars).' USING ERRCODE = '22023';
  END IF;
  IF v_role NOT IN ('org_admin','procurement_manager','branch_manager') THEN
    RAISE EXCEPTION 'FORBIDDEN: Role is not permitted to review proposals.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_proposal FROM public.proposals
  WHERE organization_id = v_org AND id = p_proposal_id FOR UPDATE;
  IF v_proposal.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Proposal not found.' USING ERRCODE = 'P0002';
  END IF;

  IF v_role = 'procurement_manager' AND v_proposal.proposal_type <> 'INTERNAL_PO_PROPOSAL' THEN
    RAISE EXCEPTION 'FORBIDDEN: Procurement managers may only review internal PO proposals.'
      USING ERRCODE = '42501';
  END IF;
  IF v_role = 'branch_manager'
     AND (v_proposal.proposal_type <> 'TRANSFER_PROPOSAL'
          OR NOT private.has_branch_access(v_org, v_proposal.source_branch_id)) THEN
    RAISE EXCEPTION 'FORBIDDEN: Only the source branch manager or org admin may review this transfer proposal.'
      USING ERRCODE = '42501';
  END IF;

  v_prev_status := v_proposal.status;
  IF v_proposal.status = 'EXPIRED'
     OR (v_proposal.status IN ('PENDING_REVIEW','APPROVED','EXECUTION_FAILED')
         AND pg_catalog.now() >= v_proposal.expires_at) THEN
    IF v_proposal.status <> 'EXPIRED' THEN
      UPDATE public.proposals
      SET status = 'EXPIRED', updated_at = pg_catalog.now()
      WHERE id = v_proposal.id;
      INSERT INTO public.audit_logs (
        organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
        action, before_state, after_state, metadata
      )
      VALUES (
        v_org, v_proposal.target_branch_id, v_uid, v_role, 'proposal', v_proposal.id,
        'proposal.expired',
        pg_catalog.jsonb_build_object('status', v_prev_status),
        pg_catalog.jsonb_build_object('status', 'EXPIRED'),
        pg_catalog.jsonb_build_object('trigger', 'approve_check')
      );
    END IF;
    RETURN pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'PROPOSAL_EXPIRED',
      'proposalId', v_proposal.id,
      'status', 'EXPIRED',
      'expiresAt', v_proposal.expires_at
    );
  END IF;

  IF p_decision = true AND v_proposal.status <> 'PENDING_REVIEW' THEN
    RAISE EXCEPTION 'INVALID_STATE: Only a PENDING_REVIEW proposal can be approved.'
      USING ERRCODE = 'P0001';
  END IF;
  IF p_decision = false AND v_proposal.status NOT IN ('PENDING_REVIEW','EXECUTION_FAILED') THEN
    RAISE EXCEPTION 'INVALID_STATE: Proposal cannot be rejected in its current state.'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_decision = true AND (v_uid = v_proposal.requested_by OR v_uid = v_proposal.last_edited_by) THEN
    RAISE EXCEPTION 'SELF_APPROVAL_FORBIDDEN: Requesters and editors cannot approve their own proposal.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO v_version
  FROM public.proposal_versions
  WHERE organization_id = v_org AND proposal_id = v_proposal.id AND version_number = p_version;
  IF v_version.id IS NULL
     OR v_version.payload_hash::text <> pg_catalog.btrim(p_payload_hash)
     OR v_version.version_number <> v_proposal.current_version
     OR v_version.payload_hash <> v_proposal.current_payload_hash THEN
    RAISE EXCEPTION 'STALE_STATE: Approval does not match the current reviewed payload.'
      USING ERRCODE = 'P0001';
  END IF;

  v_new_status := CASE WHEN p_decision THEN 'APPROVED' ELSE 'REJECTED' END;
  UPDATE public.proposals
  SET status = v_new_status,
      approved_by = CASE WHEN p_decision THEN v_uid ELSE NULL END,
      approved_at = CASE WHEN p_decision THEN pg_catalog.now() ELSE NULL END,
      rejected_by = CASE WHEN p_decision THEN NULL ELSE v_uid END,
      rejected_at = CASE WHEN p_decision THEN NULL ELSE pg_catalog.now() END,
      rejection_reason = CASE WHEN p_decision THEN NULL ELSE pg_catalog.btrim(p_reason) END,
      failure_reason = CASE WHEN p_decision THEN NULL ELSE v_proposal.failure_reason END,
      updated_at = pg_catalog.now()
  WHERE id = v_proposal.id;

  INSERT INTO public.proposal_approvals (
    organization_id, proposal_id, version_number, payload_hash, decision, decided_by, reason
  )
  VALUES (
    v_org, v_proposal.id, v_version.version_number, v_version.payload_hash, v_new_status, v_uid,
    CASE WHEN p_reason IS NULL THEN NULL ELSE pg_catalog.btrim(p_reason) END
  );

  INSERT INTO public.audit_logs (
    organization_id, branch_id, actor_id, actor_role, entity_type, entity_id,
    action, before_state, after_state, metadata
  )
  VALUES (
    v_org, v_proposal.target_branch_id, v_uid, v_role, 'proposal', v_proposal.id,
    CASE WHEN p_decision THEN 'proposal.approved' ELSE 'proposal.rejected' END,
    pg_catalog.jsonb_build_object('status', v_prev_status),
    pg_catalog.jsonb_build_object('status', v_new_status),
    pg_catalog.jsonb_build_object('version', v_version.version_number, 'payloadHash', v_version.payload_hash::text)
  );

  RETURN pg_catalog.jsonb_build_object(
    'ok', true,
    'proposalId', v_proposal.id,
    'status', v_new_status,
    'version', v_version.version_number,
    'payloadHash', v_version.payload_hash::text
  );
END;
$$;
REVOKE ALL ON FUNCTION public.fn_approve_proposal(uuid, integer, text, boolean, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_approve_proposal(uuid, integer, text, boolean, text)
  TO authenticated;
