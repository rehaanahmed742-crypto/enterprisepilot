import { createClient } from "@supabase/supabase-js";
import {
  isPlaceholderValue,
  resolveServiceRoleKey,
  validateDevelopmentTargetGuard,
} from "./env-loader.mjs";

export function createServiceRoleClient() {
  const guard = validateDevelopmentTargetGuard({ requireServiceRole: true });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL.trim();
  const serviceRoleKey = resolveServiceRoleKey();

  const supabase = createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  return { supabase, guard };
}

export async function listAllAuthUsers(supabase) {
  const users = [];
  let page = 1;
  const perPage = 1000;

  while (true) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
    if (error) {
      throw new Error(`Failed to list auth users (page ${page}): ${error.message}`);
    }
    const batch = data?.users ?? [];
    users.push(...batch);
    if (batch.length < perPage) {
      break;
    }
    page += 1;
  }

  return users;
}

export async function findAuthUserByEmail(supabase, email) {
  const normalized = email.trim().toLowerCase();
  const allUsers = await listAllAuthUsers(supabase);
  return (
    allUsers.find((u) => (u.email ?? "").trim().toLowerCase() === normalized) ?? null
  );
}

export async function ensureAuthUser(
  supabase,
  { email, password, fullName, identityKind, fixtureScope },
) {
  if (!password || isPlaceholderValue(password) || password.length < 12) {
    throw new Error(
      `Refusing weak or placeholder password for ${email}; configure at least 12 characters in private runtime .env.local.`,
    );
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existing = await findAuthUserByEmail(supabase, normalizedEmail);

  const userMetadata = {
    full_name: fullName,
    identity_kind: identityKind,
    ...(fixtureScope ? { fixture_scope: fixtureScope } : {}),
  };

  if (existing) {
    const existingKind = existing.user_metadata?.identity_kind;
    if (existingKind !== identityKind) {
      throw new Error(
        `Refusing to modify existing auth user ${normalizedEmail}: expected identity_kind="${identityKind}" but found "${existingKind ?? "<none>"}". Unrelated accounts are protected.`,
      );
    }

    const { data, error } = await supabase.auth.admin.updateUserById(existing.id, {
      password,
      email_confirm: true,
      user_metadata: userMetadata,
    });
    if (error || !data.user) {
      throw new Error(
        `Failed to update auth user ${normalizedEmail}: ${error?.message ?? "unknown error"}`,
      );
    }

    const { error: profileError } = await supabase.from("user_profiles").upsert(
      {
        id: data.user.id,
        email: normalizedEmail,
        full_name: fullName,
      },
      { onConflict: "id" },
    );
    if (profileError) {
      throw new Error(
        `Failed to upsert user_profiles for ${normalizedEmail}: ${profileError.message}`,
      );
    }
    return { user: data.user, created: false };
  }

  const { data, error } = await supabase.auth.admin.createUser({
    email: normalizedEmail,
    password,
    email_confirm: true,
    user_metadata: userMetadata,
  });

  if (error || !data.user) {
    throw new Error(
      `Failed to create auth user ${normalizedEmail}: ${error?.message ?? "unknown error"}`,
    );
  }

  const { error: profileError } = await supabase.from("user_profiles").upsert(
    {
      id: data.user.id,
      email: normalizedEmail,
      full_name: fullName,
    },
    { onConflict: "id" },
  );
  if (profileError) {
    throw new Error(
      `Failed to upsert user_profiles for ${normalizedEmail}: ${profileError.message}`,
    );
  }

  return { user: data.user, created: true };
}

export async function ensureOrganization(
  supabase,
  {
    name,
    slug,
    currencyCode = "USD",
    currencyMinorUnits = 2,
    timezone = "America/New_York",
  },
) {
  const { data: existing, error: selectErr } = await supabase
    .from("organizations")
    .select("id, name, slug, currency_code, currency_minor_units, timezone")
    .eq("slug", slug)
    .maybeSingle();

  if (selectErr) {
    throw new Error(`Failed to lookup organization "${slug}": ${selectErr.message}`);
  }

  if (existing) {
    const { data: updated, error: updateErr } = await supabase
      .from("organizations")
      .update({
        name,
        currency_code: currencyCode,
        currency_minor_units: currencyMinorUnits,
        timezone,
      })
      .eq("id", existing.id)
      .select("id, name, slug, currency_code, currency_minor_units, timezone")
      .single();
    if (updateErr) {
      throw new Error(`Failed to update organization "${slug}": ${updateErr.message}`);
    }
    return { organization: updated, created: false };
  }

  const { data: inserted, error: insertErr } = await supabase
    .from("organizations")
    .insert({
      name,
      slug,
      currency_code: currencyCode,
      currency_minor_units: currencyMinorUnits,
      timezone,
    })
    .select("id, name, slug, currency_code, currency_minor_units, timezone")
    .single();

  if (insertErr) {
    throw new Error(`Failed to create organization "${slug}": ${insertErr.message}`);
  }
  return { organization: inserted, created: true };
}

export async function ensureBranch(
  supabase,
  { organizationId, code, name, isActive = true },
) {
  const { data: existing, error: selectErr } = await supabase
    .from("branches")
    .select("id, organization_id, code, name, is_active")
    .eq("organization_id", organizationId)
    .eq("code", code)
    .maybeSingle();

  if (selectErr) {
    throw new Error(`Failed to lookup branch "${code}": ${selectErr.message}`);
  }

  if (existing) {
    const { data: updated, error: updateErr } = await supabase
      .from("branches")
      .update({ name, is_active: isActive })
      .eq("id", existing.id)
      .select("id, organization_id, code, name, is_active")
      .single();
    if (updateErr) {
      throw new Error(`Failed to update branch "${code}": ${updateErr.message}`);
    }
    return { branch: updated, created: false };
  }

  const { data: inserted, error: insertErr } = await supabase
    .from("branches")
    .insert({
      organization_id: organizationId,
      code,
      name,
      is_active: isActive,
    })
    .select("id, organization_id, code, name, is_active")
    .single();

  if (insertErr) {
    throw new Error(`Failed to create branch "${code}": ${insertErr.message}`);
  }
  return { branch: inserted, created: true };
}

export async function ensureMembershipWithBranches(
  supabase,
  {
    organizationId,
    userId,
    role,
    branchIds = [],
    isActive = true,
    allowExistingRoleChange = true,
  },
) {
  const { data: existing, error: selectErr } = await supabase
    .from("organization_memberships")
    .select("id, organization_id, user_id, role, is_active")
    .eq("user_id", userId)
    .maybeSingle();

  if (selectErr) {
    throw new Error(`Failed to lookup membership for ${userId}: ${selectErr.message}`);
  }

  if (existing && existing.organization_id !== organizationId) {
    throw new Error(
      `Refusing cross-organization membership reassignment for user ${userId}.`,
    );
  }

  if (existing && !allowExistingRoleChange && existing.role !== role) {
    throw new Error(
      `Refusing automatic role promotion/change for existing user ${userId} (current role "${existing.role}", requested "${role}").`,
    );
  }

  let membership;
  let created = false;
  if (existing) {
    const { data: updated, error: updateErr } = await supabase
      .from("organization_memberships")
      .update({ role, is_active: isActive })
      .eq("id", existing.id)
      .select("id, organization_id, user_id, role, is_active")
      .single();
    if (updateErr) {
      throw new Error(`Failed to update membership: ${updateErr.message}`);
    }
    membership = updated;
  } else {
    const { data: inserted, error: insertErr } = await supabase
      .from("organization_memberships")
      .insert({
        organization_id: organizationId,
        user_id: userId,
        role,
        is_active: isActive,
      })
      .select("id, organization_id, user_id, role, is_active")
      .single();
    if (insertErr) {
      throw new Error(`Failed to create membership: ${insertErr.message}`);
    }
    membership = inserted;
    created = true;
  }

  const { error: delErr } = await supabase
    .from("member_branch_assignments")
    .delete()
    .eq("organization_id", organizationId)
    .eq("membership_id", membership.id);

  if (delErr) {
    throw new Error(`Failed to clear branch assignments: ${delErr.message}`);
  }

  const uniqueBranchIds = [...new Set(branchIds)];
  if (isActive && uniqueBranchIds.length > 0) {
    const rows = uniqueBranchIds.map((branchId) => ({
      organization_id: organizationId,
      membership_id: membership.id,
      branch_id: branchId,
    }));
    const { error: insErr } = await supabase
      .from("member_branch_assignments")
      .insert(rows);
    if (insErr) {
      throw new Error(`Failed to insert branch assignments: ${insErr.message}`);
    }
  }

  return { membership, created };
}
