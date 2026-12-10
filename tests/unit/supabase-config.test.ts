import { describe, expect, it } from "vitest";
import { classifySupabaseApiKey, getPublicSupabaseConfig } from "@/lib/supabase/config";

function makeUnsignedJwt(role: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify({ role, iss: "supabase" })).toString(
    "base64url",
  );
  return `${header}.${payload}.sig_placeholder_12345`;
}

describe("Stage 05 Supabase public config and key-format validation", () => {
  it("reports missing keys when environment variables are absent or placeholders", () => {
    expect(getPublicSupabaseConfig({})).toEqual({
      configured: false,
      missingKeys: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
    });

    expect(
      getPublicSupabaseConfig({
        NEXT_PUBLIC_SUPABASE_URL: "https://your-dev-project-ref.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "your-supabase-anon-or-publishable-key",
      }),
    ).toEqual({
      configured: false,
      missingKeys: ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
    });
  });

  it("accepts valid sb_publishable_ and legacy anon JWT public keys", () => {
    expect(
      getPublicSupabaseConfig({
        NEXT_PUBLIC_SUPABASE_URL: "https://abcdef123456.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_valid_key_placeholder_12345",
      }),
    ).toEqual({
      configured: true,
      url: "https://abcdef123456.supabase.co",
      anonKey: "sb_publishable_valid_key_placeholder_12345",
      keyFormat: "publishable",
    });

    const anonJwt = makeUnsignedJwt("anon");
    expect(
      getPublicSupabaseConfig({
        NEXT_PUBLIC_SUPABASE_URL: "https://abcdef123456.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: anonJwt,
      }),
    ).toEqual({
      configured: true,
      url: "https://abcdef123456.supabase.co",
      anonKey: anonJwt,
      keyFormat: "legacy_anon_jwt",
    });
  });

  it("rejects privileged sb_secret_ and service_role JWT keys in public configuration", () => {
    expect(
      getPublicSupabaseConfig({
        NEXT_PUBLIC_SUPABASE_URL: "https://abcdef123456.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_secret_never_put_in_public_env_12345",
      }),
    ).toEqual({
      configured: false,
      missingKeys: ["NEXT_PUBLIC_SUPABASE_ANON_KEY"],
      privilegedKeyRejected: true,
    });

    expect(
      getPublicSupabaseConfig({
        NEXT_PUBLIC_SUPABASE_URL: "https://abcdef123456.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: makeUnsignedJwt("service_role"),
      }),
    ).toEqual({
      configured: false,
      missingKeys: ["NEXT_PUBLIC_SUPABASE_ANON_KEY"],
      privilegedKeyRejected: true,
    });

    expect(classifySupabaseApiKey("sb_secret_12345678901234567890")).toBe("privileged");
    expect(classifySupabaseApiKey(makeUnsignedJwt("service_role"))).toBe("privileged");
    expect(classifySupabaseApiKey("sb_publishable_12345678901234567890")).toBe("public");
    expect(classifySupabaseApiKey(makeUnsignedJwt("anon"))).toBe("public");
  });
});
