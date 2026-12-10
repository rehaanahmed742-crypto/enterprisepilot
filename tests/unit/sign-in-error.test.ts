import { describe, expect, it } from "vitest";
import { GENERIC_SIGN_IN_ERROR, signInErrorMessage } from "@/lib/auth/sign-in-error";

describe("sign-in error mapping", () => {
  it("keeps credential failures on the exact generic message (anti-enumeration)", () => {
    expect(signInErrorMessage({ code: "invalid_credentials", status: 400 })).toBe(
      GENERIC_SIGN_IN_ERROR,
    );
    expect(signInErrorMessage({ status: 400 })).toBe(GENERIC_SIGN_IN_ERROR);
    expect(signInErrorMessage({ status: 401 })).toBe(GENERIC_SIGN_IN_ERROR);
    expect(signInErrorMessage({ status: 403 })).toBe(GENERIC_SIGN_IN_ERROR);
    expect(GENERIC_SIGN_IN_ERROR).toBe(
      "Invalid email or password, or account is unavailable.",
    );
  });

  it("surfaces post-password account states distinctly", () => {
    expect(signInErrorMessage({ code: "email_not_confirmed", status: 400 })).toContain(
      "not been confirmed",
    );
    expect(signInErrorMessage({ code: "user_banned", status: 403 })).toContain(
      "Contact your administrator",
    );
  });

  it("surfaces rate limiting distinctly", () => {
    expect(
      signInErrorMessage({ code: "over_request_rate_limit", status: 429 }),
    ).toContain("Too many sign-in attempts");
    expect(signInErrorMessage({ status: 429 })).toContain("Too many sign-in attempts");
    expect(signInErrorMessage({ name: "AuthRetryableFetchError" })).toContain(
      "Too many sign-in attempts",
    );
  });

  it("falls back to a safe unavailable message for infrastructure failures", () => {
    expect(signInErrorMessage({ status: 500 })).toContain("unavailable right now");
    expect(signInErrorMessage({})).toContain("unavailable right now");
  });
});
