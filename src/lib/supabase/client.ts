import { createBrowserClient } from "@supabase/ssr";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import type { Database } from "@/types/database";

export function createBrowserSupabaseClient() {
  const config = getPublicSupabaseConfig();
  if (!config.configured) {
    throw new Error("Supabase public configuration is not available.");
  }

  return createBrowserClient<Database>(config.url, config.anonKey);
}
