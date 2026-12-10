import { afterEach, describe, expect, it } from "vitest";
import {
  classifySupabaseKey,
  extractSupabaseProjectRef,
  inspectDbUrlMetadata,
  validateDevelopmentTargetGuard,
} from "../../scripts/env-loader.mjs";

function makeJwt(role: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify({ role, iss: "supabase" })).toString(
    "base64url",
  );
  return `${header}.${payload}.sig_placeholder_12345`;
}

const TRACKED_KEYS = [
  "SUPABASE_TARGET_ENV",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_DB_URL",
] as const;

const ORIGINAL_ENV = Object.fromEntries(TRACKED_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const key of TRACKED_KEYS) {
    const val = ORIGINAL_ENV[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
});

describe("Stage 05 database target and key-format guards", () => {
  it("classifies publishable, secret, and legacy JWT keys accurately", () => {
    expect(classifySupabaseKey("sb_publishable_12345678901234567890")).toBe("public");
    expect(classifySupabaseKey(makeJwt("anon"))).toBe("public");
    expect(classifySupabaseKey("sb_secret_12345678901234567890")).toBe("privileged");
    expect(classifySupabaseKey(makeJwt("service_role"))).toBe("privileged");
    expect(classifySupabaseKey("short")).toBe("invalid");
  });

  it("extracts Supabase project references from API and DB connection URIs", () => {
    expect(extractSupabaseProjectRef("https://abcdefghij.supabase.co")).toBe(
      "abcdefghij",
    );
    expect(
      inspectDbUrlMetadata(
        "postgresql://postgres:secret-pw@db.abcdefghij.supabase.co:5432/postgres",
      ),
    ).toMatchObject({
      valid: true,
      host: "db.abcdefghij.supabase.co",
      projectRef: "abcdefghij",
      isLocalHost: false,
    });
    expect(
      inspectDbUrlMetadata(
        "postgresql://postgres.abcdefghij:secret-pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres",
      ),
    ).toMatchObject({
      valid: true,
      projectRef: "abcdefghij",
      isLocalHost: false,
    });
  });

  it("blocks localhost DBs, project mismatches, and swapped public/secret keys", () => {
    process.env.SUPABASE_TARGET_ENV = "development";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://projone123.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_secret_swapped_privileged_key_123";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_real_service_key_12345";

    expect(() => validateDevelopmentTargetGuard({ requireServiceRole: true })).toThrow(
      /Privileged secret\/service_role key detected in NEXT_PUBLIC_SUPABASE_ANON_KEY/,
    );

    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "sb_publishable_real_public_key_1234";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_publishable_wrong_public_key_1234";
    expect(() => validateDevelopmentTargetGuard({ requireServiceRole: true })).toThrow(
      /Public anon\/publishable key detected in SUPABASE_SERVICE_ROLE_KEY/,
    );

    process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_real_service_key_12345";
    process.env.SUPABASE_DB_URL =
      "postgresql://postgres:secret-pw@127.0.0.1:54322/postgres";
    expect(() =>
      validateDevelopmentTargetGuard({ requireDbUrl: true, requireServiceRole: true }),
    ).toThrow(/Refusing local Docker\/localhost database target/);

    process.env.SUPABASE_DB_URL =
      "postgresql://postgres:secret-pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres";
    expect(() =>
      validateDevelopmentTargetGuard({ requireDbUrl: true, requireServiceRole: true }),
    ).toThrow(/postgres\.<project-ref>/);

    process.env.SUPABASE_DB_URL =
      "postgresql://postgres.otherproj999:secret-pw@aws-1-eu-west-1.pooler.supabase.com:5432/postgres";
    expect(() =>
      validateDevelopmentTargetGuard({ requireDbUrl: true, requireServiceRole: true }),
    ).toThrow(/Target mismatch/);

    process.env.SUPABASE_DB_URL =
      "postgresql://postgres.projone123:secret-pw@aws-0-us-east-1.pooler.supabase.com:5432/postgres";
    expect(
      validateDevelopmentTargetGuard({ requireDbUrl: true, requireServiceRole: true }),
    ).toMatchObject({
      targetEnv: "development",
      apiProjectRef: "projone123",
      dbMeta: { projectRef: "projone123", isPoolerHost: true },
    });

    process.env.SUPABASE_DB_URL =
      "postgresql://postgres:secret-pw@db.otherproj999.supabase.co:5432/postgres";
    expect(() =>
      validateDevelopmentTargetGuard({ requireDbUrl: true, requireServiceRole: true }),
    ).toThrow(/Target mismatch/);

    process.env.SUPABASE_DB_URL =
      "postgresql://postgres:secret-pw@db.projone123.supabase.co:5432/postgres";
    expect(
      validateDevelopmentTargetGuard({ requireDbUrl: true, requireServiceRole: true }),
    ).toMatchObject({
      targetEnv: "development",
      apiProjectRef: "projone123",
    });
  });
});
