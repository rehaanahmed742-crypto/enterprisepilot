import { describe, expect, it } from "vitest";
import {
  inventoryValuationMinor,
  previewDiscountTax,
  suggestedReplenishmentQty,
} from "@/lib/replenishment";

describe("suggestedReplenishmentQty", () => {
  it("covers lead+cover demand net of on-hand/transit", () => {
    expect(
      suggestedReplenishmentQty({
        availableQty: 10,
        inTransitQty: 5,
        reorderThreshold: 5,
        avgDailySales: 2,
        leadTimeDays: 7,
        targetCoverDays: 14,
      }),
    ).toBe(27); // ceil(2*21)=42 - 15
  });
  it("falls back to 2x threshold - on hand when no sales velocity", () => {
    expect(
      suggestedReplenishmentQty({
        availableQty: 3,
        inTransitQty: 2,
        reorderThreshold: 10,
        avgDailySales: 0,
        leadTimeDays: 7,
        targetCoverDays: 14,
      }),
    ).toBe(15);
  });
  it("never negative", () => {
    expect(
      suggestedReplenishmentQty({
        availableQty: 100,
        inTransitQty: 0,
        reorderThreshold: 5,
        avgDailySales: 1,
        leadTimeDays: 1,
        targetCoverDays: 1,
      }),
    ).toBe(0);
  });
});

describe("inventoryValuationMinor", () => {
  it("sums qty*cost in minor units", () => {
    expect(
      inventoryValuationMinor([
        { qty: 3, unitCostMinor: 250 },
        { qty: 2, unitCostMinor: 100 },
      ]),
    ).toBe(950);
    expect(inventoryValuationMinor([])).toBe(0);
  });
  it("rejects unsafe/negative inputs", () => {
    expect(() => inventoryValuationMinor([{ qty: -1, unitCostMinor: 1 }])).toThrow();
    expect(() => inventoryValuationMinor([{ qty: 1.5, unitCostMinor: 1 }])).toThrow();
    expect(() => inventoryValuationMinor([{ qty: 1, unitCostMinor: -5 }])).toThrow();
  });
});

describe("previewDiscountTax (shadow)", () => {
  it("zero bps equals subtotal exactly", () => {
    expect(
      previewDiscountTax({ subtotalMinor: 12345, discountBps: 0, taxBps: 0 }),
    ).toEqual({ discountMinor: 0, taxMinor: 0, totalMinor: 12345 });
  });
  it("discounts subtotal then taxes remainder, half-up", () => {
    // 10% off 10000 = 1000; 20% tax on 9000 = 1800; total 10800
    expect(
      previewDiscountTax({ subtotalMinor: 10000, discountBps: 1000, taxBps: 2000 }),
    ).toEqual({ discountMinor: 1000, taxMinor: 1800, totalMinor: 10800 });
  });
});
