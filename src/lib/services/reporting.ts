import type { SupabaseClient } from "@supabase/supabase-js";
import type { AuthorizedContext, Database } from "@/types/database";

export interface ReportRangeInput {
  startDate: string;
  endDate: string;
}

export interface ResolvedReportRange {
  from: string;
  to: string;
  timezone: string;
}

export interface SalesSummaryReport {
  grossSalesMinor: number;
  returnsMinor: number;
  netSalesMinor: number;
  currencyCode: string;
  currencyMinorUnits: number;
}

export interface BranchComparisonRow {
  branchId: string;
  branchCode: string;
  branchName: string;
  grossSalesMinor: number;
  returnsMinor: number;
  netSalesMinor: number;
  currencyCode: string;
  currencyMinorUnits: number;
}

export interface DailySalesPoint {
  saleDate: string;
  grossSalesMinor: number;
  returnsMinor: number;
  netSalesMinor: number;
}

export interface BestSellerRow {
  productId: string;
  sku: string;
  name: string;
  unitsSold: number;
  grossSalesMinor: number;
}

export interface LowStockRow {
  branchId: string;
  branchCode: string;
  branchName: string;
  productId: string;
  sku: string;
  name: string;
  availableQty: number;
  inTransitQty: number;
  reorderThreshold: number;
}

export interface PendingOperationsReport {
  pendingTransfers: number;
  pendingPurchaseOrders: number;
}

export interface ReportingDashboardData {
  range: ResolvedReportRange;
  branchId: string | null;
  salesSummary: SalesSummaryReport;
  branchComparison: BranchComparisonRow[];
  dailyTrend: DailySalesPoint[];
  bestSellers: BestSellerRow[];
  lowStock: LowStockRow[];
  pendingOperations: PendingOperationsReport | null;
  comparisonAvailable: boolean;
}

/** Inclusive calendar window in the organization's timezone. */
export function recentReportDates(
  timezone: string,
  days = 7,
  now = new Date(),
): ReportRangeInput {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  const endDate = `${parts.year}-${parts.month}-${parts.day}`;
  return { startDate: addDays(endDate, 1 - days), endDate };
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function zonedOffsetMillis(instant: Date, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(
    formatter.formatToParts(instant).map((part) => [part.type, part.value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

function zonedDateToUtc(dateText: string, timeZone: string): Date {
  const wallClock = new Date(`${dateText}T00:00:00.000Z`);
  if (!Number.isFinite(wallClock.getTime())) throw new RangeError("Invalid report date.");
  // Find the UTC instant whose wall-clock time in timeZone is midnight:
  // utc = wall - offset(utc). Iterate from the wall-clock guess; converges in
  // one step for fixed offsets and two across DST transitions.
  let instant = wallClock.getTime();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const offset = zonedOffsetMillis(new Date(instant), timeZone);
    const next = wallClock.getTime() - offset;
    if (next === instant) break;
    instant = next;
  }
  return new Date(instant);
}

function isRealCalendarDate(dateText: string): boolean {
  const parsed = new Date(`${dateText}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateText
  );
}

function addDays(dateText: string, days: number): string {
  const date = new Date(`${dateText}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * Resolves inclusive local calendar dates into a UTC half-open interval.
 * The upper bound is the first instant of the day after endDate.
 */
export function resolveReportRange(
  input: ReportRangeInput,
  timeZone: string,
): { ok: true; range: ResolvedReportRange } | { ok: false; message: string } {
  const { startDate, endDate } = input;
  if (!DATE_PATTERN.test(startDate) || !DATE_PATTERN.test(endDate)) {
    return { ok: false, message: "Dates must use YYYY-MM-DD format." };
  }
  if (!isRealCalendarDate(startDate)) {
    return { ok: false, message: "Start date is not a real calendar date." };
  }
  if (!isRealCalendarDate(endDate)) {
    return { ok: false, message: "End date is not a real calendar date." };
  }
  if (endDate < startDate) {
    return { ok: false, message: "End date must be on or after start date." };
  }
  const dayCount = Math.round(
    (new Date(`${endDate}T00:00:00.000Z`).getTime() -
      new Date(`${startDate}T00:00:00.000Z`).getTime()) /
      86_400_000,
  );
  if (dayCount + 1 > 366) {
    return { ok: false, message: "Reporting ranges cannot exceed 366 days." };
  }
  if (!timeZone) {
    return { ok: false, message: "Organization timezone is not configured." };
  }

  try {
    const from = zonedDateToUtc(startDate, timeZone);
    const to = zonedDateToUtc(addDays(endDate, 1), timeZone);
    return {
      ok: true,
      range: { from: from.toISOString(), to: to.toISOString(), timezone: timeZone },
    };
  } catch {
    return { ok: false, message: "Unable to resolve the organization timezone." };
  }
}

function asSalesSummary(value: unknown): SalesSummaryReport {
  const v = value as Record<string, unknown>;
  return {
    grossSalesMinor: Number(v.grossSalesMinor ?? 0),
    returnsMinor: Number(v.returnsMinor ?? 0),
    netSalesMinor: Number(v.netSalesMinor ?? 0),
    currencyCode: String(v.currencyCode ?? "USD"),
    currencyMinorUnits: Number(v.currencyMinorUnits ?? 2),
  };
}

/**
 * Calls the deterministic reporting RPCs. Branch-scoped managers cannot run
 * org-wide comparison or pending-operations reports, so those are skipped.
 */
export async function loadReportingDashboard(
  supabase: SupabaseClient<Database>,
  ctx: AuthorizedContext,
  input: ReportRangeInput & { branchId?: string | null; bestSellerLimit?: number },
): Promise<{ ok: true; data: ReportingDashboardData } | { ok: false; message: string }> {
  const resolved = resolveReportRange(input, ctx.organization.timezone);
  if (!resolved.ok) return resolved;

  const branchId = input.branchId ?? null;
  const limit = Math.min(50, Math.max(1, input.bestSellerLimit ?? 10));
  const comparisonAvailable = ctx.role !== "branch_manager";

  const [summaryRes, trendRes, sellersRes, lowStockRes, comparisonRes, pendingRes] =
    await Promise.all([
      supabase.rpc("fn_sales_summary", {
        p_from: resolved.range.from,
        p_to: resolved.range.to,
        p_branch_id: branchId,
      }),
      supabase.rpc("fn_daily_sales_trend", {
        p_from: resolved.range.from,
        p_to: resolved.range.to,
        p_branch_id: branchId,
      }),
      supabase.rpc("fn_best_sellers", {
        p_from: resolved.range.from,
        p_to: resolved.range.to,
        p_branch_id: branchId,
        p_limit: limit,
      }),
      supabase.rpc("fn_low_stock_summary", { p_branch_id: branchId }),
      comparisonAvailable
        ? supabase.rpc("fn_branch_comparison", {
            p_from: resolved.range.from,
            p_to: resolved.range.to,
          })
        : Promise.resolve({ data: [], error: null }),
      comparisonAvailable
        ? supabase.rpc("fn_pending_operations", {})
        : Promise.resolve({ data: null, error: null }),
    ]);

  const firstError =
    summaryRes.error ??
    trendRes.error ??
    sellersRes.error ??
    lowStockRes.error ??
    comparisonRes.error ??
    pendingRes.error;
  if (firstError) {
    return { ok: false, message: `Reporting query failed: ${firstError.message}` };
  }

  return {
    ok: true,
    data: {
      range: resolved.range,
      branchId,
      salesSummary: asSalesSummary(summaryRes.data),
      branchComparison: (comparisonRes.data ?? []) as unknown as BranchComparisonRow[],
      dailyTrend: (trendRes.data ?? []) as unknown as DailySalesPoint[],
      bestSellers: (sellersRes.data ?? []) as unknown as BestSellerRow[],
      lowStock: (lowStockRes.data ?? []) as unknown as LowStockRow[],
      pendingOperations: pendingRes.data as unknown as PendingOperationsReport | null,
      comparisonAvailable,
    },
  };
}
