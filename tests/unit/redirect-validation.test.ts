import { describe, expect, it } from "vitest";
import { isPublicRoutePath, sanitizeRedirectPath } from "@/lib/validation/redirect";

describe("Stage 05 post-login redirect validation", () => {
  it("preserves safe relative application paths and query/hash fragments", () => {
    expect(sanitizeRedirectPath("/")).toBe("/");
    expect(sanitizeRedirectPath("/inventory")).toBe("/inventory");
    expect(sanitizeRedirectPath("/settings?tab=members#top")).toBe(
      "/settings?tab=members#top",
    );
  });

  it("coerces missing, external, protocol-relative, backslash, and auth-loop targets to /", () => {
    expect(sanitizeRedirectPath(undefined)).toBe("/");
    expect(sanitizeRedirectPath(null)).toBe("/");
    expect(sanitizeRedirectPath("")).toBe("/");
    expect(sanitizeRedirectPath("   ")).toBe("/");
    expect(sanitizeRedirectPath("https://evil.example/phish")).toBe("/");
    expect(sanitizeRedirectPath("http://127.0.0.1:9999/steal")).toBe("/");
    expect(sanitizeRedirectPath("//evil.example")).toBe("/");
    expect(sanitizeRedirectPath("///evil.example")).toBe("/");
    expect(sanitizeRedirectPath("/\\evil.example")).toBe("/");
    expect(sanitizeRedirectPath("/%2f%2fevil.example")).toBe("/");
    expect(sanitizeRedirectPath("/%5cevil.example")).toBe("/");
    expect(sanitizeRedirectPath("javascript:alert(1)")).toBe("/");
    expect(sanitizeRedirectPath("/inventory\nHost:evil")).toBe("/");
    expect(sanitizeRedirectPath("/login")).toBe("/");
    expect(sanitizeRedirectPath("/login?next=/settings")).toBe("/");
    expect(sanitizeRedirectPath("/auth/callback")).toBe("/");
  });

  it("classifies public vs protected route paths accurately", () => {
    expect(isPublicRoutePath("/login")).toBe(true);
    expect(isPublicRoutePath("/api/health")).toBe(true);
    expect(isPublicRoutePath("/auth/callback")).toBe(true);
    expect(isPublicRoutePath("/")).toBe(false);
    expect(isPublicRoutePath("/inventory")).toBe(false);
    expect(isPublicRoutePath("/settings")).toBe(false);
    expect(isPublicRoutePath("/api/reports/export")).toBe(false);
  });
});
