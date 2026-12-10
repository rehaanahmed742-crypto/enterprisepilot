import { afterEach, describe, expect, it } from "vitest";
import { clientKeyFromHeaders, createRateLimiter } from "@/lib/rate-limit";

describe("createRateLimiter", () => {
  it("allows up to limit then denies with retry-after, resets after window", () => {
    const rl = createRateLimiter({ limit: 2, windowMs: 1000 });
    expect(rl.check("k", 0).allowed).toBe(true);
    expect(rl.check("k", 100).allowed).toBe(true);
    const denied = rl.check("k", 200);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfterMs).toBe(800);
    expect(rl.check("other", 200).allowed).toBe(true);
    expect(rl.check("k", 1000).allowed).toBe(true);
  });
});

describe("clientKeyFromHeaders", () => {
  const prev = process.env.EP_TRUST_PROXY;
  afterEach(() => {
    if (prev === undefined) delete process.env.EP_TRUST_PROXY;
    else process.env.EP_TRUST_PROXY = prev;
  });
  it("ignores forwarded IP unless proxy trusted", () => {
    delete process.env.EP_TRUST_PROXY;
    const h = new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" });
    expect(clientKeyFromHeaders(h)).toBe("local");
    process.env.EP_TRUST_PROXY = "1";
    expect(clientKeyFromHeaders(h)).toBe("1.2.3.4");
    expect(clientKeyFromHeaders(new Headers())).toBe("local");
  });
});
