export interface StockForecastInput {
  availableQty: number;
  inTransitQty: number;
  reorderThreshold: number;
  unitsSoldInRange: number;
  rangeDays: number;
  leadTimeDays?: number;
  coverDays?: number;
}

export interface StockForecast {
  avgDailySales: number;
  daysOfCover: number | null;
  suggestedQty: number;
  slowMoving: boolean;
  insufficientHistory: boolean;
  willStockOutBeforeDelivery: boolean;
}

/** Deterministic forecast from the already-loaded report window. */
export function forecastStock(input: StockForecastInput): StockForecast {
  const rangeDays = Math.max(1, Math.floor(input.rangeDays) || 1);
  const lead = Math.max(0, input.leadTimeDays ?? 7);
  const cover = Math.max(0, input.coverDays ?? 14);
  const insufficientHistory = input.rangeDays < 7;
  const avgDailySales = Math.max(0, input.unitsSoldInRange) / rangeDays;
  const daysOfCover = avgDailySales > 0 ? input.availableQty / avgDailySales : null;
  const demandQty = Math.ceil(avgDailySales * (lead + cover));
  const thresholdQty = Math.max(
    0,
    input.reorderThreshold * 2 - input.availableQty - input.inTransitQty,
  );
  const suggestedQty =
    avgDailySales > 0
      ? Math.max(0, demandQty - input.availableQty - input.inTransitQty)
      : thresholdQty;
  return {
    avgDailySales,
    daysOfCover,
    suggestedQty,
    slowMoving: avgDailySales > 0 && daysOfCover !== null && daysOfCover > 180,
    insufficientHistory,
    willStockOutBeforeDelivery: daysOfCover !== null && daysOfCover < lead,
  };
}
