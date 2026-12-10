-- Stage 05: Core Tenancy, Identity, Membership, Branch Assignment, and Audit Schema
-- Scope strictly limited to Stage 05 per DATABASE.md §3.1 and §3.7 (audit_logs).
-- Inventory, sales, transfers, procurement, reporting, and AI tables are deferred.

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon;

-- ---------------------------------------------------------------------------
-- 1. Trigger Helpers (hardened with empty search_path)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.set_updated_at() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.validate_iana_timezone()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.timezone IS NULL
     OR NEW.timezone <> pg_catalog.btrim(NEW.timezone)
     OR NOT EXISTS (
       SELECT 1
       FROM pg_catalog.pg_timezone_names tz
       WHERE tz.name = NEW.timezone
     ) THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Invalid IANA timezone "%".', COALESCE(NEW.timezone, '<null>')
      USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.validate_iana_timezone() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'FORBIDDEN: audit_logs is append-only and cannot be modified, deleted, or truncated.'
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION private.prevent_audit_log_mutation() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Tenancy, Identity, Membership, and Branch Scope Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.organizations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 2 AND 64),
  currency_code char(3) NOT NULL CHECK (currency_code ~ '^[A-Z]{3}$'),
  currency_minor_units smallint NOT NULL DEFAULT 2 CHECK (currency_minor_units BETWEEN 0 AND 4),
  timezone text NOT NULL CHECK (char_length(btrim(timezone)) > 0 AND timezone = btrim(timezone)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_organizations_validate_timezone
  BEFORE INSERT OR UPDATE OF timezone ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION private.validate_iana_timezone();

CREATE TRIGGER trg_organizations_updated_at
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$'),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, code)
);

CREATE INDEX idx_branches_org_active
  ON public.branches (organization_id, is_active);

CREATE TRIGGER trg_branches_updated_at
  BEFORE UPDATE ON public.branches
  FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.user_profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL CHECK (char_length(btrim(email)) > 0 AND position('@' IN email) > 1),
  full_name text NOT NULL CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_profiles_email
  ON public.user_profiles (email);

CREATE TRIGGER trg_user_profiles_updated_at
  BEFORE UPDATE ON public.user_profiles
  FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.organization_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  user_id uuid NOT NULL REFERENCES public.user_profiles(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (
    role IN (
      'org_admin',
      'branch_manager',
      'procurement_manager',
      'sales_staff',
      'read_only_analyst'
    )
  ),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id),
  UNIQUE (organization_id, id)
);

CREATE INDEX idx_memberships_org_role
  ON public.organization_memberships (organization_id, role, is_active);

CREATE TRIGGER trg_organization_memberships_updated_at
  BEFORE UPDATE ON public.organization_memberships
  FOR EACH ROW
  EXECUTE FUNCTION private.set_updated_at();

CREATE TABLE public.member_branch_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, membership_id)
    REFERENCES public.organization_memberships(organization_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES public.branches(organization_id, id)
    ON DELETE RESTRICT,
  UNIQUE (membership_id, branch_id)
);

CREATE INDEX idx_mba_branch
  ON public.member_branch_assignments (organization_id, branch_id, membership_id);

-- ---------------------------------------------------------------------------
-- 3. Append-Only Audit Records
-- ---------------------------------------------------------------------------

CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  branch_id uuid NULL,
  actor_id uuid NULL REFERENCES public.user_profiles(id) ON DELETE RESTRICT,
  actor_role text NOT NULL CHECK (
    actor_role IN (
      'org_admin',
      'branch_manager',
      'procurement_manager',
      'sales_staff',
      'read_only_analyst',
      'system'
    )
  ),
  entity_type text NOT NULL CHECK (char_length(btrim(entity_type)) > 0),
  entity_id uuid NOT NULL,
  action text NOT NULL CHECK (char_length(btrim(action)) > 0),
  before_state jsonb NULL,
  after_state jsonb NULL,
  metadata jsonb NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (actor_id IS NOT NULL OR actor_role = 'system'),
  FOREIGN KEY (organization_id, branch_id)
    REFERENCES public.branches(organization_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX idx_audit_org_time
  ON public.audit_logs (organization_id, created_at DESC);

CREATE INDEX idx_audit_org_branch_time
  ON public.audit_logs (organization_id, branch_id, created_at DESC);

CREATE INDEX idx_audit_entity
  ON public.audit_logs (organization_id, entity_type, entity_id);

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE OR TRUNCATE ON public.audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.prevent_audit_log_mutation();

-- ---------------------------------------------------------------------------
-- 4. Auth User -> Profile Mirror Trigger (NEVER assigns org/role membership)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.sync_user_profile_from_auth()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_email text;
  v_full_name text;
BEGIN
  v_email := COALESCE(
    NULLIF(pg_catalog.btrim(NEW.email), ''),
    NEW.id::text || '@unknown.invalid'
  );
  v_full_name := COALESCE(
    NULLIF(pg_catalog.btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(pg_catalog.btrim(pg_catalog.split_part(v_email, '@', 1)), ''),
    'User'
  );

  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.user_profiles (id, email, full_name)
    VALUES (NEW.id, v_email, pg_catalog.left(v_full_name, 120))
    ON CONFLICT (id) DO UPDATE
      SET email = EXCLUDED.email,
          updated_at = pg_catalog.now();
  ELSE
    UPDATE public.user_profiles
    SET email = v_email,
        updated_at = pg_catalog.now()
    WHERE id = NEW.id
      AND email IS DISTINCT FROM v_email;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.set_updated_at() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.validate_iana_timezone() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.prevent_audit_log_mutation() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION private.sync_user_profile_from_auth() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_profile_sync ON auth.users;
CREATE TRIGGER on_auth_user_profile_sync
  AFTER INSERT OR UPDATE OF email ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_user_profile_from_auth();
