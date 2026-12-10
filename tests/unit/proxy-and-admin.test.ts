import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { handleProxySession } from "@/lib/supabase/proxy";

function makeJwt(role: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify({ role, iss: "supabase" })).toString(
    "base64url",
  );
  return `${header}.${payload}.sig_placeholder_12345`;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Stage 05 proxy setup-required guards and admin key checks", () => {
  it("fails closed in handleProxySession when Supabase public env is absent", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");

    const healthRes = await handleProxySession(
      new NextRequest("http://127.0.0.1:3000/api/health"),
    );
    expect(healthRes.status).toBe(200);

    const apiRes = await handleProxySession(
      new NextRequest("http://127.0.0.1:3000/api/reports/export"),
    );
    expect(apiRes.status).toBe(503);
    expect(apiRes.headers.get("cache-control")).toContain("no-store");
    expect(await apiRes.json()).toEqual({
      ok: false,
      error: {
        code: "UNAUTHENTICATED",
        message: "Authentication service is not configured.",
      },
    });

    const pageRes = await handleProxySession(
      new NextRequest("http://127.0.0.1:3000/inventory", {
        headers: { host: "127.0.0.1:3000" },
      }),
    );
    expect(pageRes.status).toBe(307);
    const redirectLocation = new URL(pageRes.headers.get("location")!);
    expect(redirectLocation.pathname).toBe("/login");
    expect(redirectLocation.searchParams.get("next")).toBe("/inventory");
    expect(redirectLocation.searchParams.get("reason")).toBe("setup_required");
  });

  it("enforces privileged key type and server-only window guard in createAdminSupabaseClient", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://abcdef123456.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "sb_publishable_12345678901234567890");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sb_publishable_wrong_public_key_1234");
    expect(() => createAdminSupabaseClient()).toThrow(/missing or invalid/);

    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", makeJwt("service_role"));
    expect(() => createAdminSupabaseClient()).not.toThrow();

    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    vi.stubEnv("SUPABASE_SECRET_KEY", "sb_secret_valid_secret_key_1234567");
    expect(() => createAdminSupabaseClient()).not.toThrow();

    vi.stubGlobal("window", {});
    expect(() => createAdminSupabaseClient()).toThrow(
      /must never execute in browser code/,
    );
  });
});
