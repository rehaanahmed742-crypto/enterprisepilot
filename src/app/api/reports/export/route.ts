import { NextResponse, type NextRequest } from "next/server";
import { requireAuthorizedContext } from "@/lib/auth/context";
import { hasAuthorizedBranch } from "@/lib/auth/permissions";
import { toCsv } from "@/lib/reporting/csv";
import { loadReportingDashboard } from "@/lib/services/reporting";
import { clientKeyFromHeaders, exportRateLimiter } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

function errorResponse(message: string, status: number) {
  return NextResponse.json({ error: { code: "REQUEST_ERROR", message } }, { status });
}

export async function GET(request: NextRequest) {
  const auth = await requireAuthorizedContext({ capability: "reports:export" });
  if (!auth.ok) {
    return errorResponse(
      auth.error.message,
      auth.error.code === "UNAUTHENTICATED" ? 401 : 403,
    );
  }

  const rate = exportRateLimiter.check(clientKeyFromHeaders(request.headers));
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: {
          code: "REQUEST_ERROR",
          message: "Too many export requests. Please wait and try again.",
        },
      },
      {
        status: 429,
        headers: { "retry-after": String(Math.ceil(rate.retryAfterMs / 1000)) },
      },
    );
  }

  const params = request.nextUrl.searchParams;
  const startDate = params.get("startDate") ?? "";
  const endDate = params.get("endDate") ?? "";
  const format = (params.get("format") ?? "csv").toLowerCase();
  const branchId = params.get("branchId");

  if (format !== "csv" && format !== "json") {
    return errorResponse("format must be csv or json.", 400);
  }
  if (
    branchId &&
    auth.context.role === "branch_manager" &&
    !hasAuthorizedBranch(auth.context, branchId)
  ) {
    return errorResponse("No access to the requested branch.", 403);
  }

  const report = await loadReportingDashboard(auth.supabase, auth.context, {
    startDate,
    endDate,
    branchId,
  });
  if (!report.ok) return errorResponse(report.message, 400);

  const { data } = report;
  const stamp = `${data.range.timezone} ${data.range.from}..${data.range.to}`;

  if (format === "json") {
    return new NextResponse(JSON.stringify(data, null, 2), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": 'attachment; filename="enterprisepilot-report.json"',
        "cache-control": "no-store",
      },
    });
  }

  const rows: unknown[][] = [["Section", "Metric", "Value"]];
  rows.push(["Range", "Timezone", data.range.timezone]);
  rows.push(["Range", "From (UTC)", data.range.from]);
  rows.push(["Range", "To (UTC, exclusive)", data.range.to]);
  rows.push(["Sales", "Gross Sales (minor)", data.salesSummary.grossSalesMinor]);
  rows.push(["Sales", "Returns (minor)", data.salesSummary.returnsMinor]);
  rows.push(["Sales", "Net Sales (minor)", data.salesSummary.netSalesMinor]);
  rows.push(["Currency", "Code", data.salesSummary.currencyCode]);
  rows.push(["Currency", "Minor units", data.salesSummary.currencyMinorUnits]);
  for (const row of data.branchComparison) {
    rows.push(["Branch Comparison", `${row.branchCode} net (minor)`, row.netSalesMinor]);
  }
  for (const point of data.dailyTrend) {
    rows.push(["Daily Trend", point.saleDate, point.netSalesMinor]);
  }
  for (const seller of data.bestSellers) {
    rows.push(["Best Seller", seller.sku, seller.unitsSold]);
  }
  for (const row of data.lowStock) {
    rows.push(["Low Stock", `${row.branchCode}/${row.sku}`, row.availableQty]);
  }
  if (data.pendingOperations) {
    rows.push([
      "Operations",
      "Pending transfers",
      data.pendingOperations.pendingTransfers,
    ]);
    rows.push([
      "Operations",
      "Pending purchase orders",
      data.pendingOperations.pendingPurchaseOrders,
    ]);
  }
  rows.push(["Metadata", "Generated range", stamp]);

  return new NextResponse(toCsv(["Section", "Metric", "Value"], rows), {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="enterprisepilot-report.csv"',
      "cache-control": "no-store",
    },
  });
}
