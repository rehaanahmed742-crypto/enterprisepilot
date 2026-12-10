/**
 * Pure business helpers (no DB, no checkout wiring).
 * Money stays in integer minor units; bps math is half-up integer.
 */

export function suggestedReplenishmentQty(input: {
  availableQty: number;
  inTransitQty: number;
  reorderThreshold: number;
  avgDailySales: number;
  leadTimeDays: number;
  targetCoverDays: number;
}): number {
  const onHandPlusTransit = input.availableQty + input.inTransitQty;
  if (input.avgDailySales > 0) {
    const demand = Math.ceil(
      input.avgDailySales * (input.leadTimeDays + input.targetCoverDays),
    );
    return Math.max(0, demand - onHandPlusTransit);
  }
  return Math.max(0, input.reorderThreshold * 2 - onHandPlusTransit);
}

export function inventoryValuationMinor(
  rows: readonly { qty: number; unitCostMinor: number }[],
): number {
  let total = 0;
  for (const row of rows) {
    if (!Number.isSafeInteger(row.qty) || row.qty < 0) {
      throw new Error("valuation qty must be a non-negative integer");
    }
    if (!Number.isSafeInteger(row.unitCostMinor) || row.unitCostMinor < 0) {
      throw new Error("valuation unit cost must be a non-negative integer (minor units)");
    }
    total += row.qty * row.unitCostMinor;
    if (!Number.isSafeInteger(total)) {
      throw new Error("valuation total exceeds safe integer range");
    }
  }
  return total;
}

function applyBps(amountMinor: number, bps: number): number {
  // Half-up: (amount*bps + 5000) / 10000, integer arithmetic.
  return Math.floor((amountMinor * bps + 5_000) / 10_000);
}

/**
 * SHADOW preview only — intentionally NOT wired into checkout. Totals are
 * unchanged until the money-path slice (customers/discounts/tax migration)
 * is finance-reviewed. With bps=0 the result equals the subtotal exactly.
 */
export function previewDiscountTax(input: {
  subtotalMinor: number;
  discountBps: number;
  taxBps: number;
}): { discountMinor: number; taxMinor: number; totalMinor: number } {
  const discountMinor = applyBps(input.subtotalMinor, input.discountBps);
  const taxable = input.subtotalMinor - discountMinor;
  const taxMinor = applyBps(taxable, input.taxBps);
  return { discountMinor, taxMinor, totalMinor: taxable + taxMinor };
}
