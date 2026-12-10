import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Loads variables from `<cwd>/.env.local` (inside the internal ext4 runner)
 * into `process.env` without overwriting already-set shell variables and
 * without printing any secret values.
 */
export function loadRunnerEnvFile(baseDir = process.cwd()) {
  const envPath = path.join(baseDir, ".env.local");
  if (!existsSync(envPath)) {
    return { loaded: false, envPath };
  }

  if (typeof process.loadEnvFile === "function") {
    const existingKeys = new Set(Object.keys(process.env));
    const snapshot = new Map();
    for (const key of existingKeys) {
      snapshot.set(key, process.env[key]);
    }
    process.loadEnvFile(envPath);
    for (const [key, value] of snapshot.entries()) {
      if (value !== undefined) {
        process.env[key] = value;
      }
    }
    return { loaded: true, envPath };
  }

  const content = readFileSync(envPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined && process.env[key] !== "") continue;
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }

  return { loaded: true, envPath };
}

export function isPlaceholderValue(value) {
  if (!value || typeof value !== "string") return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  return (
    trimmed.includes("your-dev-project-ref") ||
    trimmed.includes("your-supabase-") ||
    trimmed.includes("your-db-password") ||
    trimmed.includes("replace-with-strong-private-") ||
    trimmed.endsWith("@example.invalid")
  );
}

function decodeJwtRole(token) {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  try {
    const parsed = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof parsed?.role === "string" ? parsed.role : null;
  } catch {
    return null;
  }
}

export function classifySupabaseKey(rawKey) {
  const key = rawKey?.trim() ?? "";
  if (!key || isPlaceholderValue(key) || key.length < 20) {
    return "invalid";
  }
  if (key.startsWith("sb_secret_")) return "privileged";
  if (key.startsWith("sb_publishable_")) return "public";
  if (key.startsWith("eyJ")) {
    const role = decodeJwtRole(key);
    if (role === "service_role" || role === "supabase_admin") return "privileged";
    if (role === "anon") return "public";
  }
  return "invalid";
}

export function resolvePublicSupabaseKey(env = process.env) {
  const primary = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  const fallback = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  if (
    classifySupabaseKey(primary) === "privileged" ||
    classifySupabaseKey(fallback) === "privileged"
  ) {
    return primary && classifySupabaseKey(primary) === "privileged" ? primary : fallback;
  }
  return primary || fallback || undefined;
}

export function resolveServiceRoleKey(env = process.env) {
  const primary = env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  const fallback = env.SUPABASE_SECRET_KEY?.trim() ?? "";
  return primary || fallback || undefined;
}

export function extractSupabaseProjectRef(supabaseUrl) {
  if (!supabaseUrl) return null;
  try {
    const parsed = new URL(supabaseUrl);
    const match = parsed.hostname.match(/^([a-z0-9-]+)\.supabase\.co$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function inspectDbUrlMetadata(dbUrl) {
  if (!dbUrl || isPlaceholderValue(dbUrl)) {
    return { valid: false, reason: "Missing or placeholder SUPABASE_DB_URL." };
  }
  let parsed;
  try {
    parsed = new URL(dbUrl);
  } catch {
    return { valid: false, reason: "SUPABASE_DB_URL is not a valid URL." };
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    return {
      valid: false,
      reason: "SUPABASE_DB_URL must use postgres:// or postgresql://.",
    };
  }
  if (!parsed.password) {
    return { valid: false, reason: "SUPABASE_DB_URL is missing the database password." };
  }

  const host = parsed.hostname;
  const port = parsed.port || "5432";
  const database = parsed.pathname.replace(/^\//, "") || "postgres";
  const isLocalHost = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const isTransactionPooler = port === "6543";
  const isPoolerHost = host.toLowerCase().endsWith(".pooler.supabase.com");

  let projectRef = null;
  const directMatch = host.match(/^db\.([a-z0-9-]+)\.supabase\.co$/i);
  if (directMatch) {
    projectRef = directMatch[1];
  } else {
    const decodedUser = decodeURIComponent(parsed.username || "");
    const poolerMatch = decodedUser.match(/^postgres\.([a-z0-9-]+)$/i);
    if (poolerMatch) {
      projectRef = poolerMatch[1];
    }
  }

  return {
    valid: true,
    host,
    port,
    database,
    isLocalHost,
    isTransactionPooler,
    isPoolerHost,
    projectRef,
  };
}

export function validateDevelopmentTargetGuard({
  requireDbUrl = false,
  requireServiceRole = false,
} = {}) {
  const targetEnv = (process.env.SUPABASE_TARGET_ENV ?? "").trim();
  if (targetEnv !== "development") {
    throw new Error(
      `Refusing database operation: SUPABASE_TARGET_ENV must be set to "development" (got "${targetEnv || "<unset>"}").`,
    );
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  if (!supabaseUrl || isPlaceholderValue(supabaseUrl)) {
    throw new Error("Missing or placeholder NEXT_PUBLIC_SUPABASE_URL.");
  }
  const parsedApiUrl = new URL(supabaseUrl);
  if (
    parsedApiUrl.hostname === "localhost" ||
    parsedApiUrl.hostname === "127.0.0.1" ||
    parsedApiUrl.hostname === "::1"
  ) {
    throw new Error(
      `Refusing local Supabase API host (${parsedApiUrl.hostname}); Stage 05 requires an isolated hosted Supabase Development project.`,
    );
  }
  const apiRef = extractSupabaseProjectRef(supabaseUrl);

  const publicKey = resolvePublicSupabaseKey();
  const publicKeyKind = classifySupabaseKey(publicKey);
  if (publicKeyKind === "privileged") {
    throw new Error(
      "Privileged secret/service_role key detected in NEXT_PUBLIC_SUPABASE_ANON_KEY; replace it with the public anon/publishable key.",
    );
  }
  if (publicKeyKind !== "public") {
    throw new Error("Missing or invalid NEXT_PUBLIC_SUPABASE_ANON_KEY.");
  }

  if (requireServiceRole) {
    const serviceRole = resolveServiceRoleKey();
    const serviceRoleKind = classifySupabaseKey(serviceRole);
    if (serviceRoleKind === "public") {
      throw new Error(
        "Public anon/publishable key detected in SUPABASE_SERVICE_ROLE_KEY; configure a privileged secret/service_role key.",
      );
    }
    if (serviceRoleKind !== "privileged") {
      throw new Error("Missing or invalid SUPABASE_SERVICE_ROLE_KEY.");
    }
  }

  let dbMeta = null;
  if (
    requireDbUrl ||
    (process.env.SUPABASE_DB_URL && !isPlaceholderValue(process.env.SUPABASE_DB_URL))
  ) {
    const dbUrl = process.env.SUPABASE_DB_URL?.trim();
    dbMeta = inspectDbUrlMetadata(dbUrl);
    if (!dbMeta.valid) {
      throw new Error(dbMeta.reason);
    }
    if (dbMeta.isLocalHost) {
      throw new Error(
        `Refusing local Docker/localhost database target (${dbMeta.host}); Stage 05 requires an isolated hosted Supabase Development project.`,
      );
    }
    if (dbMeta.isPoolerHost && apiRef && !dbMeta.projectRef) {
      throw new Error(
        "Pooler SUPABASE_DB_URL must use the postgres.<project-ref> user form; plain postgres user does not identify the tenant.",
      );
    }
    if (apiRef && dbMeta.projectRef && apiRef !== dbMeta.projectRef) {
      throw new Error(
        `Target mismatch: NEXT_PUBLIC_SUPABASE_URL ref (${apiRef}) does not match SUPABASE_DB_URL ref (${dbMeta.projectRef}).`,
      );
    }
  }

  return {
    targetEnv,
    supabaseUrlHost: new URL(supabaseUrl).hostname,
    apiProjectRef: apiRef,
    dbMeta,
  };
}
