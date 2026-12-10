/** Deterministic integer-minor-unit money helpers (DEC-011). */
export const MAX_MINOR_UNITS = 9_007_199_254_740_991;

export function assertMinorUnits(value: number, label = "amount"): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_MINOR_UNITS) {
    throw new RangeError(`${label} must be an integer in [0, ${MAX_MINOR_UNITS}].`);
  }
  return value;
}

export function multiplyMinorUnits(unitMinor: number, quantity: number): number {
  assertMinorUnits(unitMinor, "unitMinor");
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    throw new RangeError("quantity must be a positive integer.");
  }
  const total = unitMinor * quantity;
  if (!Number.isSafeInteger(total) || total > MAX_MINOR_UNITS) {
    throw new RangeError("monetary overflow.");
  }
  return total;
}

export function sumMinorUnits(values: readonly number[]): number {
  let total = 0;
  for (const value of values) {
    assertMinorUnits(value);
    total += value;
    if (!Number.isSafeInteger(total) || total > MAX_MINOR_UNITS) {
      throw new RangeError("monetary overflow.");
    }
  }
  return total;
}

/** Formats minor units for display only; never used in calculations. */
export function formatMinorUnits(
  minor: number,
  minorUnits: number,
  currency: string,
): string {
  assertMinorUnits(minor);
  if (!Number.isInteger(minorUnits) || minorUnits < 0 || minorUnits > 4) {
    throw new RangeError("currency minor-unit precision must be 0-4.");
  }
  const factor = 10 ** minorUnits;
  const major = Math.floor(minor / factor);
  const fraction = minor % factor;
  return minorUnits === 0
    ? `${currency} ${major}`
    : `${currency} ${major}.${String(fraction).padStart(minorUnits, "0")}`;
}

export function formatMinorDecimal(minor: number, minorUnits: number): string {
  assertMinorUnits(minor);
  if (!Number.isInteger(minorUnits) || minorUnits < 0 || minorUnits > 4) {
    throw new RangeError("currency minor-unit precision must be 0-4.");
  }
  if (minorUnits === 0) {
    return String(minor);
  }
  const factor = 10 ** minorUnits;
  const major = Math.floor(minor / factor);
  const fraction = minor % factor;
  return `${major}.${String(fraction).padStart(minorUnits, "0")}`;
}

/**
 * Deterministic string-based conversion from major currency display strings
 * (e.g. "19.95") into exact minor integer units without float rounding bugs.
 */
export function parseMajorToMinor(raw: string, minorUnits: number): number | null {
  if (!Number.isInteger(minorUnits) || minorUnits < 0 || minorUnits > 4) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) {
    return null;
  }
  const [wholePart = "0", fracPart = ""] = trimmed.split(".");
  if (fracPart.length > minorUnits) {
    return null;
  }
  const paddedFrac = minorUnits === 0 ? "" : fracPart.padEnd(minorUnits, "0");
  const combined =
    BigInt(wholePart) * BigInt(10 ** minorUnits) + BigInt(paddedFrac || "0");
  if (combined < 0n || combined > BigInt(MAX_MINOR_UNITS)) {
    return null;
  }
  return Number(combined);
}
