import { describe, expect, it } from "vitest";
import { sparklinePoints } from "@/lib/reporting/sparkline";
import { forecastStock } from "@/lib/reporting/forecast";

describe("sparklinePoints", () => {
  it("returns empty for no values and a flat line for one", () => {
    expect(sparklinePoints([])).toBe("");
    expect(sparklinePoints([5])).toBe("4,40 556,40");
  });
  it("maps min/max to inverted y and flat series to midline", () => {
    const pts = sparklinePoints([0, 10]).split(" ");
    expect(pts).toHaveLength(2);
    expect(pts[0]?.endsWith(",76")).toBe(true);
    expect(pts[1]?.endsWith(",4")).toBe(true);
    expect(sparklinePoints([3, 3])).toBe("4,40 556,40");
  });
});

describe("forecastStock", () => {
  it("computes cover, suggestion, stockout and slow-moving", () => {
    const f = forecastStock({
      availableQty: 7,
      inTransitQty: 0,
      reorderThreshold: 5,
      unitsSoldInRange: 70,
      rangeDays: 7,
      leadTimeDays: 7,
      coverDays: 14,
    });
    expect(f.avgDailySales).toBe(10);
    expect(f.daysOfCover).toBeCloseTo(0.7);
    expect(f.suggestedQty).toBe(203); // ceil(10*21) - 7
    expect(f.willStockOutBeforeDelivery).toBe(true);
    expect(f.slowMoving).toBe(false);
    expect(f.insufficientHistory).toBe(false);
  });
  it("falls back to threshold when no sales; flags short history", () => {
    const f = forecastStock({
      availableQty: 2,
      inTransitQty: 1,
      reorderThreshold: 10,
      unitsSoldInRange: 0,
      rangeDays: 3,
    });
    expect(f.daysOfCover).toBeNull();
    expect(f.suggestedQty).toBe(17); // 20 - 3
    expect(f.insufficientHistory).toBe(true);
  });
  it("flags slow movers over 180 days cover", () => {
    const f = forecastStock({
      availableQty: 1000,
      inTransitQty: 0,
      reorderThreshold: 5,
      unitsSoldInRange: 7,
      rangeDays: 7,
    });
    expect(f.slowMoving).toBe(true);
    expect(f.suggestedQty).toBe(0);
  });
});
