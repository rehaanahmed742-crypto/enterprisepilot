/**
 * In-memory fixed-window limiter. Per-instance only (single dev/runner
 * process); swap for a shared store before multi-instance production.
 * ponytail: in-memory window, upgrade to Redis/DB when deployed multi-instance.
 */
export interface RateLimiter {
  check(key: string, nowMs?: number): { allowed: boolean; retryAfterMs: number };
}

export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
}): RateLimiter {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return {
    check(key, nowMs = Date.now()) {
      const bucket = buckets.get(key);
      if (!bucket || nowMs >= bucket.resetAt) {
        buckets.set(key, { count: 1, resetAt: nowMs + options.windowMs });
        return { allowed: true, retryAfterMs: 0 };
      }
      if (bucket.count >= options.limit) {
        return { allowed: false, retryAfterMs: bucket.resetAt - nowMs };
      }
      bucket.count += 1;
      return { allowed: true, retryAfterMs: 0 };
    },
  };
}

export const exportRateLimiter = createRateLimiter({
  limit: 30,
  windowMs: 60_000,
});
export const aiAskRateLimiter = createRateLimiter({
  limit: 10,
  windowMs: 60_000,
});

/**
 * IP is trusted only when EP_TRUST_PROXY=1 (deployment sits behind a proxy
 * that sets X-Forwarded-For). Otherwise the key is a constant local bucket,
 * so spoofed headers cannot be used to evade or to poison another user.
 */
export function clientKeyFromHeaders(headers: Headers): string {
  if (process.env.EP_TRUST_PROXY !== "1") return "local";
  const forwarded = headers.get("x-forwarded-for");
  const ip = forwarded?.split(",")[0]?.trim();
  return ip ? ip : "local";
}
