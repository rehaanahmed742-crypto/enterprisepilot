#!/usr/bin/env node
import { isPlaceholderValue, loadRunnerEnvFile } from "./env-loader.mjs";
import {
  createServiceRoleClient,
  ensureAuthUser,
  ensureBranch,
  ensureMembershipWithBranches,
  ensureOrganization,
} from "./supabase-admin-helpers.mjs";

const RESERVED_FIXTURE_SLUGS = new Set(["demo-org-a", "demo-org-b"]);

async function main() {
  loadRunnerEnvFile();
  const { supabase, guard } = createServiceRoleClient();

  const email = process.env.EP_BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.EP_BOOTSTRAP_ADMIN_PASSWORD?.trim();
  const fullName =
    process.env.EP_BOOTSTRAP_ADMIN_NAME?.trim() || "Bootstrap Administrator";
  const orgName =
    process.env.EP_BOOTSTRAP_ORG_NAME?.trim() || "EnterprisePilot Primary Org";
  const orgSlug =
    process.env.EP_BOOTSTRAP_ORG_SLUG?.trim().toLowerCase() || "enterprisepilot-primary";
  const orgTimezone = process.env.EP_BOOTSTRAP_ORG_TIMEZONE?.trim() || "America/New_York";
  const orgCurrency = process.env.EP_BOOTSTRAP_ORG_CURRENCY?.trim() || "USD";

  if (!email || isPlaceholderValue(email)) {
    throw new Error(
      "Missing or placeholder EP_BOOTSTRAP_ADMIN_EMAIL in private runtime .env.local.",
    );
  }
  if (!password || isPlaceholderValue(password) || password.length < 12) {
    throw new Error(
      "Missing, placeholder, or weak EP_BOOTSTRAP_ADMIN_PASSWORD (minimum 12 characters) in private runtime .env.local.",
    );
  }

  if (RESERVED_FIXTURE_SLUGS.has(orgSlug) || orgSlug.startsWith("ep-test-")) {
    throw new Error(
      `EP_BOOTSTRAP_ORG_SLUG ("${orgSlug}") collides with reserved demo/test fixture namespaces.`,
    );
  }
  if (
    email.endsWith("@demo.enterprisepilot.test") ||
    email.endsWith("@ep-test.enterprisepilot.test")
  ) {
    throw new Error(
      `EP_BOOTSTRAP_ADMIN_EMAIL ("${email}") must be distinct from synthetic demo/test fixture domains.`,
    );
  }

  const { organization, created: orgCreated } = await ensureOrganization(supabase, {
    name: orgName,
    slug: orgSlug,
    currencyCode: orgCurrency,
    currencyMinorUnits: 2,
    timezone: orgTimezone,
  });

  const { data: existingBranches, error: branchQueryErr } = await supabase
    .from("branches")
    .select("id, code")
    .eq("organization_id", organization.id)
    .limit(1);

  if (branchQueryErr) {
    throw new Error(`Failed checking organization branches: ${branchQueryErr.message}`);
  }

  let initialBranch = existingBranches?.[0] ?? null;
  if (!initialBranch) {
    const createdBranch = await ensureBranch(supabase, {
      organizationId: organization.id,
      code: "BR-HQ",
      name: "Headquarters",
      isActive: true,
    });
    initialBranch = createdBranch.branch;
  }

  const { user, created: userCreated } = await ensureAuthUser(supabase, {
    email,
    password,
    fullName,
    identityKind: "bootstrap_admin",
  });

  const { membership, created: membershipCreated } = await ensureMembershipWithBranches(
    supabase,
    {
      organizationId: organization.id,
      userId: user.id,
      role: "org_admin",
      branchIds: [],
      isActive: true,
      allowExistingRoleChange: false,
    },
  );

  if (orgCreated || userCreated || membershipCreated) {
    const { error: auditErr } = await supabase.from("audit_logs").insert({
      organization_id: organization.id,
      branch_id: null,
      actor_id: user.id,
      actor_role: "org_admin",
      entity_type: "membership",
      entity_id: membership.id,
      action: "bootstrap.admin_initialized",
      before_state: null,
      after_state: {
        target_user_id: user.id,
        role: "org_admin",
        is_active: true,
        identity_kind: "bootstrap_admin",
      },
      metadata: {
        org_slug: organization.slug,
        initial_branch_code: initialBranch?.code ?? null,
      },
    });
    if (auditErr) {
      throw new Error(`Failed recording bootstrap audit log: ${auditErr.message}`);
    }
  }

  console.log(
    `[db:bootstrap] ok target=${guard.apiProjectRef ?? guard.supabaseUrlHost} org=${organization.slug} (${orgCreated ? "created" : "existing"}) admin=${email} (${userCreated ? "created" : "updated"}) membership=${membership.role}`,
  );
}

main().catch((err) => {
  console.error("[db:bootstrap error]", err?.message ?? String(err));
  process.exit(1);
});
