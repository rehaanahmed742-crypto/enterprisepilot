import { describe, expect, it } from "vitest";
import { mapSupabaseRpcError } from "@/lib/supabase/rpc";

describe("Stage 05 Supabase RPC error mapping", () => {
  it("maps prefixed domain errors cleanly without leaking internal SQL state", () => {
    expect(
      mapSupabaseRpcError({
        code: "28000",
        message: "UNAUTHENTICATED: Active session required.",
      }),
    ).toEqual({
      code: "UNAUTHENTICATED",
      message: "Active session required.",
    });

    expect(
      mapSupabaseRpcError({
        code: "42501",
        message:
          "FORBIDDEN: Only an active organization administrator can manage memberships.",
      }),
    ).toEqual({
      code: "FORBIDDEN",
      message: "Only an active organization administrator can manage memberships.",
    });

    expect(
      mapSupabaseRpcError({
        code: "P0002",
        message: "NOT_FOUND: Membership not found in this organization.",
      }),
    ).toEqual({
      code: "NOT_FOUND",
      message: "Membership not found in this organization.",
    });

    expect(
      mapSupabaseRpcError({
        code: "P0001",
        message:
          "INVALID_STATE: Organization must retain at least one active organization administrator.",
      }),
    ).toEqual({
      code: "INVALID_STATE",
      message: "Organization must retain at least one active organization administrator.",
    });
  });

  it("maps unprefixed PostgreSQL SQLSTATE codes safely", () => {
    expect(
      mapSupabaseRpcError({ code: "42501", message: "permission denied" }).code,
    ).toBe("FORBIDDEN");
    expect(mapSupabaseRpcError({ code: "23505", message: "duplicate key" }).code).toBe(
      "INVALID_STATE",
    );
    expect(mapSupabaseRpcError({ code: "23503", message: "fk violation" }).code).toBe(
      "VALIDATION_ERROR",
    );
    expect(mapSupabaseRpcError(null).code).toBe("INTERNAL_ERROR");
  });
});
