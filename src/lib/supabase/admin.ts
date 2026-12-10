import { createClient } from "@supabase/supabase-js";
import { classifySupabaseApiKey, getPublicSupabaseConfig } from "@/lib/supabase/config";
import type { Database } from "@/types/database";

/**
 * Bounded privileged client strictly for server-side setup/cron/test utilities.
 * Must NEVER be imported in Client Components or standard user-facing routes.
 */
export function createAdminSupabaseClient() {
  if (typeof window !== "undefined") {
    throw new Error("Admin Supabase client must never execute in browser code.");
  }

  const publicConfig = getPublicSupabaseConfig();
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.SUPABASE_SECRET_KEY?.trim() ||
    "";

  if (
    !publicConfig.configured ||
    !serviceRoleKey ||
    classifySupabaseApiKey(serviceRoleKey) !== "privileged"
  ) {
    throw new Error(
      "Server-only Supabase privileged credentials (SUPABASE_SERVICE_ROLE_KEY / sb_secret_) are missing or invalid.",
    );
  }

  return createClient<Database>(publicConfig.url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}
