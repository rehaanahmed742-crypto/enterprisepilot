-- Stage 05 follow-up: grant explicit table privileges to service_role so
-- bootstrap, fixture seeding, and integration test setup/cleanup work via PostgREST
-- without modifying previously applied Stage 05 migrations.
-- Note: audit_logs remains protected against UPDATE/DELETE by trg_audit_logs_immutable.

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organizations TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.branches TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_profiles TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organization_memberships TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.member_branch_assignments TO service_role;
GRANT SELECT, INSERT ON TABLE public.audit_logs TO service_role;
