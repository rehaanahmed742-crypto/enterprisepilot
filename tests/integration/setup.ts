import {
  classifySupabaseKey,
  inspectDbUrlMetadata,
  isPlaceholderValue,
  loadRunnerEnvFile,
  resolvePublicSupabaseKey,
  resolveServiceRoleKey,
  validateDevelopmentTargetGuard,
} from "../../scripts/env-loader.mjs";

loadRunnerEnvFile();

const missing: string[] = [];
if ((process.env.SUPABASE_TARGET_ENV ?? "").trim() !== "development") {
  missing.push("SUPABASE_TARGET_ENV=development");
}
if (isPlaceholderValue(process.env.NEXT_PUBLIC_SUPABASE_URL)) {
  missing.push("NEXT_PUBLIC_SUPABASE_URL");
}
if (classifySupabaseKey(resolvePublicSupabaseKey()) !== "public") {
  missing.push("NEXT_PUBLIC_SUPABASE_ANON_KEY (public anon or sb_publishable_ key)");
}
if (classifySupabaseKey(resolveServiceRoleKey()) !== "privileged") {
  missing.push("SUPABASE_SERVICE_ROLE_KEY (privileged service_role or sb_secret_ key)");
}
if (isPlaceholderValue(process.env.SUPABASE_DB_URL)) {
  missing.push("SUPABASE_DB_URL");
} else {
  const dbMeta = inspectDbUrlMetadata(process.env.SUPABASE_DB_URL?.trim());
  if (!dbMeta.valid || dbMeta.isTransactionPooler) {
    missing.push("SUPABASE_DB_URL (direct/session port 5432 URI)");
  }
}
if (isPlaceholderValue(process.env.EP_TEST_USER_PASSWORD)) {
  missing.push("EP_TEST_USER_PASSWORD");
}

if (missing.length > 0) {
  throw new Error(
    `[INTEGRATION BLOCKED — UNEXECUTED] Real database RLS & security integration tests require hosted Supabase Development credentials in the internal runner (.env.local). Missing or invalid: ${missing.join(", ")}`,
  );
}

validateDevelopmentTargetGuard({
  requireServiceRole: true,
  requireDbUrl: true,
});
