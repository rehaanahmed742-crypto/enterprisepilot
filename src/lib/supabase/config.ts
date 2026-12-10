import { z } from "zod";

const PUBLIC_SUPABASE_URL_SCHEMA = z.url().refine((value) => {
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.hostname.includes("your-dev-project-ref")
    );
  } catch {
    return false;
  }
}, "Valid Supabase project URL required");

export type SupabaseKeyKind = "public" | "privileged" | "invalid";

function decodeJwtRole(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1] || !parts[2]) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const parsed = JSON.parse(globalThis.atob(padded)) as { role?: unknown };
    return typeof parsed.role === "string" ? parsed.role : null;
  } catch {
    return null;
  }
}

export function classifySupabaseApiKey(rawKey: string | undefined): SupabaseKeyKind {
  const key = rawKey?.trim() ?? "";
  if (
    key.length < 20 ||
    key.includes("your-supabase-anon") ||
    key.includes("your-supabase-service-role")
  ) {
    return "invalid";
  }

  if (key.startsWith("sb_secret_")) {
    return "privileged";
  }
  if (key.startsWith("sb_publishable_")) {
    return "public";
  }

  if (key.startsWith("eyJ")) {
    const role = decodeJwtRole(key);
    if (role === "service_role" || role === "supabase_admin") return "privileged";
    if (role === "anon") return "public";
  }

  return "invalid";
}

export type PublicSupabaseConfigState =
  | {
      configured: true;
      url: string;
      anonKey: string;
      keyFormat: "publishable" | "legacy_anon_jwt";
    }
  | {
      configured: false;
      missingKeys: Array<"NEXT_PUBLIC_SUPABASE_URL" | "NEXT_PUBLIC_SUPABASE_ANON_KEY">;
      privilegedKeyRejected?: boolean;
    };

export function getPublicSupabaseConfig(
  env: Record<string, string | undefined> = {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  },
): PublicSupabaseConfigState {
  const rawUrl = env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const primaryPublic = env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  const fallbackPublic = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim() ?? "";
  const rawAnonKey = primaryPublic || fallbackPublic;

  const missingKeys: Array<"NEXT_PUBLIC_SUPABASE_URL" | "NEXT_PUBLIC_SUPABASE_ANON_KEY"> =
    [];

  const urlResult = PUBLIC_SUPABASE_URL_SCHEMA.safeParse(rawUrl);
  if (!urlResult.success) {
    missingKeys.push("NEXT_PUBLIC_SUPABASE_URL");
  }

  // Reject immediately if ANY public variable holds a privileged secret/service_role key
  const privilegedInAnyPublicVar =
    classifySupabaseApiKey(primaryPublic) === "privileged" ||
    classifySupabaseApiKey(fallbackPublic) === "privileged";

  const keyKind = classifySupabaseApiKey(rawAnonKey);
  if (privilegedInAnyPublicVar || keyKind !== "public" || !rawAnonKey) {
    missingKeys.push("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  }

  if (
    missingKeys.length > 0 ||
    !urlResult.success ||
    privilegedInAnyPublicVar ||
    keyKind !== "public" ||
    !rawAnonKey
  ) {
    return {
      configured: false,
      missingKeys,
      ...(privilegedInAnyPublicVar ? { privilegedKeyRejected: true } : {}),
    };
  }

  return {
    configured: true,
    url: urlResult.data,
    anonKey: rawAnonKey,
    keyFormat: rawAnonKey.startsWith("sb_publishable_")
      ? "publishable"
      : "legacy_anon_jwt",
  };
}

export function isSupabaseConfigured(): boolean {
  return getPublicSupabaseConfig().configured;
}
