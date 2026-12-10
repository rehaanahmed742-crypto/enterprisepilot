import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, UserRole } from "@/types/database";

export function ensureAuthUser(
  supabase: SupabaseClient<Database>,
  params: {
    email: string;
    password: string;
    fullName: string;
    identityKind: string;
    fixtureScope?: string;
  },
): Promise<{ user: { id: string; email?: string }; created: boolean }>;

export function ensureOrganization(
  supabase: SupabaseClient<Database>,
  params: {
    name: string;
    slug: string;
    currencyCode?: string;
    currencyMinorUnits?: number;
    timezone?: string;
  },
): Promise<{
  organization: {
    id: string;
    name: string;
    slug: string;
    currency_code: string;
    currency_minor_units: number;
    timezone: string;
  };
  created: boolean;
}>;

export function ensureBranch(
  supabase: SupabaseClient<Database>,
  params: {
    organizationId: string;
    code: string;
    name: string;
    isActive?: boolean;
  },
): Promise<{
  branch: {
    id: string;
    organization_id: string;
    code: string;
    name: string;
    is_active: boolean;
  };
  created: boolean;
}>;

export function ensureMembershipWithBranches(
  supabase: SupabaseClient<Database>,
  params: {
    organizationId: string;
    userId: string;
    role: UserRole;
    branchIds?: string[];
    isActive?: boolean;
    allowExistingRoleChange?: boolean;
  },
): Promise<{
  membership: {
    id: string;
    organization_id: string;
    user_id: string;
    role: UserRole;
    is_active: boolean;
  };
  created: boolean;
}>;
