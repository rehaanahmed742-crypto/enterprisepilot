import { createHash } from "node:crypto";

/**
 * Derives a deterministic UUID string from ordered key parts so idempotent
 * server retries produce identical request signatures rather than random UUIDs.
 */
export function deriveDeterministicUuid(parts: readonly string[]): string {
  const bytes = Buffer.from(
    createHash("sha256").update(JSON.stringify(parts), "utf8").digest().subarray(0, 16),
  );
  // Set RFC-4122 version (4-bit 0101 = v5-style) and variant (10xx) bits cleanly.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
