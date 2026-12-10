import Link from "next/link";
import { ArrowRight } from "lucide-react";
import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireRouteAccess } from "@/lib/auth/context";
import { loadReportingDashboard, recentReportDates } from "@/lib/services/reporting";
import { canAccessRoute, hasCapability } from "@/lib/auth/permissions";
import { PRIMARY_NAV_ITEMS } from "@/lib/navigation";
import { ROLE_LABELS } from "@/types/database";
import { sparklinePoints } from "@/lib/reporting/sparkline";
import { forecastStock } from "@/lib/reporting/forecast";
import { StatusMessage } from "@/components/shell/status-message";
import { HealthCheckPanel } from "@/components/shell/health-check-panel";
import { SavedReports } from "@/components/shell/saved-reports";

export const dynamic = "force-dynamic";

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const access = await requireRouteAccess("/");
  if (!access.allowed) {
    if (access.reason !== "forbidden_role") {
      return (
        <WorkspaceAccessDenied
          userEmail={access.userEmail}
          reason={access.reason}
          fullHeight={false}
        />
      );
    }
    return (
      <RouteAccessDenied
        routeLabel="Overview"
        role={access.context.role}
        requiredSummary="Overview requires the org:view capability, which every active workspace role holds. Your role does not currently grant it."
      />
    );
  }

  const { context, supabase } = access;
  const params = await searchParams;
  const defaults = recentReportDates(context.organization.timezone, 30);
  const dates = {
    startDate:
      typeof params.startDate === "string" ? params.startDate : defaults.startDate,
    endDate: typeof params.endDate === "string" ? params.endDate : defaults.endDate,
  };
  const branchId = context.activeBranchId === "all" ? null : context.activeBranchId;
  const report = hasCapability(context.role, "reports:view")
    ? await loadReportingDashboard(supabase, context, { ...dates, branchId })
    : null;
  const data = report?.ok ? report.data : null;
  const currency = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: context.organization.currencyCode,
    minimumFractionDigits: context.organization.currencyMinorUnits,
    maximumFractionDigits: context.organization.currencyMinorUnits,
  });
  const money = (minor: number) =>
    currency.format(minor / 10 ** context.organization.currencyMinorUnits);
  const exportQuery = new URLSearchParams({
    ...dates,
    ...(branchId ? { branchId } : {}),
  });
  const rangeDays =
    Math.max(
      1,
      Math.round((Date.parse(dates.endDate) - Date.parse(dates.startDate)) / 86_400_000) +
        1,
    ) || 30;
  const visibleModules = PRIMARY_NAV_ITEMS.filter(
    (item) => item.href !== "/" && canAccessRoute(context.role, item.href),
  );

  const activeScopeSummary =
    context.activeBranchId === "all"
      ? `All Authorized Branches (${context.eligibleBranches.length})`
      : (context.eligibleBranches.find((b) => b.id === context.activeBranchId)?.name ??
        "Authorized Branch");

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="default">Operations overview</Badge>
          <Badge variant="outline">{context.organization.name}</Badge>
          <Badge variant="secondary">{ROLE_LABELS[context.role]}</Badge>
        </div>

        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            EnterprisePilot Operations Workbench
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
            Signed in as{" "}
            <span className="font-medium text-foreground">{context.user.fullName}</span> (
            {context.user.email}) with scope{" "}
            <span className="font-medium text-foreground">{activeScopeSummary}</span> in{" "}
            {context.organization.currencyCode} ({context.organization.timezone}).
          </p>
        </div>
      </section>

      <HealthCheckPanel />

      {report ? (
        <section aria-label="Business reports" className="space-y-4">
          <form className="flex flex-wrap items-end gap-3" method="get">
            <label className="space-y-1 text-sm">
              From date
              <input
                className="block rounded-md border bg-background p-2"
                type="date"
                name="startDate"
                defaultValue={dates.startDate}
                required
              />
            </label>
            <label className="space-y-1 text-sm">
              Through date
              <input
                className="block rounded-md border bg-background p-2"
                type="date"
                name="endDate"
                defaultValue={dates.endDate}
                required
              />
            </label>
            <button
              className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground"
              type="submit"
            >
              Update reports
            </button>
            {data && (
              <a
                className="p-2 text-sm text-primary underline"
                href={`/api/reports/export?${exportQuery}`}
              >
                Download CSV
              </a>
            )}
          </form>
          <p className="text-xs text-muted-foreground">
            Inclusive dates in {context.organization.timezone}. Stock and pending work
            reflect current state.
          </p>
          {!report.ok && (
            <StatusMessage
              tone="error"
              message={`Reports could not be loaded: ${report.message}`}
            />
          )}
          <SavedReports startDate={dates.startDate} endDate={dates.endDate} />
          {data && (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ["Gross sales", money(data.salesSummary.grossSalesMinor)],
                  ["Returns", money(data.salesSummary.returnsMinor)],
                  ["Net sales", money(data.salesSummary.netSalesMinor)],
                  ["Low-stock rows", data.lowStock.length.toString()],
                ].map(([label, value]) => (
                  <Card key={label} size="sm">
                    <CardHeader>
                      <CardDescription>{label}</CardDescription>
                      <CardTitle className="text-2xl tabular-nums">{value}</CardTitle>
                    </CardHeader>
                  </Card>
                ))}
              </div>
              {data.pendingOperations && (
                <p className="rounded-lg border p-4 text-sm">
                  Across the organization:{" "}
                  <Link className="underline" href="/transfers">
                    {data.pendingOperations.pendingTransfers} pending transfers
                  </Link>{" "}
                  and{" "}
                  <Link className="underline" href="/procurement">
                    {data.pendingOperations.pendingPurchaseOrders} pending purchase orders
                  </Link>
                  .
                </p>
              )}
              {data.dailyTrend.length === 0 && data.bestSellers.length === 0 && (
                <Card>
                  <CardHeader>
                    <CardTitle>Getting started</CardTitle>
                    <CardDescription>
                      No sales recorded for this period yet. Record stock and sales in the
                      modules below and they will appear here automatically.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ul className="divide-y text-sm">
                      {visibleModules.slice(0, 4).map((item) => (
                        <li className="flex justify-between gap-3 py-2" key={item.href}>
                          <Link className="text-primary underline" href={item.href}>
                            {item.label}
                          </Link>
                          <span className="text-muted-foreground">
                            {item.description}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}
              <div className="grid gap-4 lg:grid-cols-2">
                <Card>
                  <CardHeader>
                    <CardTitle>Daily net sales</CardTitle>
                    <CardDescription>
                      Returns are counted on their return date. Net sales is revenue, not
                      profit.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    {data.dailyTrend.length > 1 && (
                      <>
                        <svg
                          aria-hidden="true"
                          className="mb-3 h-20 w-full text-primary"
                          viewBox="0 0 560 80"
                          preserveAspectRatio="none"
                        >
                          <polyline
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            points={sparklinePoints(
                              data.dailyTrend.map((point) => point.netSalesMinor),
                            )}
                          />
                        </svg>
                        <p className="sr-only">
                          Daily net sales trend chart. Exact values are in the table
                          below.
                        </p>
                      </>
                    )}
                    <div className="max-h-72 overflow-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr>
                            <th className="text-left">Date</th>
                            <th className="text-right">Net sales</th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.dailyTrend.map((point) => (
                            <tr className="border-t" key={point.saleDate}>
                              <td className="py-2">{point.saleDate}</td>
                              <td className="text-right tabular-nums">
                                {money(point.netSalesMinor)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {!data.dailyTrend.length && (
                      <p className="py-3 text-sm text-muted-foreground">
                        No sales recorded for this period.
                      </p>
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>Best sellers</CardTitle>
                    <CardDescription>
                      Products ranked by units sold in the selected period.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ul className="divide-y text-sm">
                      {data.bestSellers.map((row) => (
                        <li
                          className="flex justify-between gap-3 py-2"
                          key={row.productId}
                        >
                          <span>
                            {row.name} · {row.sku}
                          </span>
                          <span className="shrink-0 tabular-nums">
                            {row.unitsSold} units
                          </span>
                        </li>
                      ))}
                    </ul>
                    {!data.bestSellers.length && (
                      <p className="text-sm text-muted-foreground">
                        No product sales in this period.
                      </p>
                    )}
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>Stock attention</CardTitle>
                    <CardDescription>
                      Available stock at or below the reorder threshold.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ul className="divide-y text-sm">
                      {data.lowStock.slice(0, 10).map((row) => {
                        const seller = data.bestSellers.find(
                          (s) => s.productId === row.productId,
                        );
                        const fc = forecastStock({
                          availableQty: row.availableQty,
                          inTransitQty: row.inTransitQty,
                          reorderThreshold: row.reorderThreshold,
                          unitsSoldInRange: seller?.unitsSold ?? 0,
                          rangeDays,
                        });
                        return (
                          <li
                            className="flex justify-between gap-3 py-2"
                            key={`${row.branchId}-${row.productId}`}
                          >
                            <span>
                              {row.branchCode} · {row.sku}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              {row.availableQty} / {row.reorderThreshold}
                              {fc.insufficientHistory
                                ? " · insufficient sales history"
                                : fc.daysOfCover !== null
                                  ? ` · ~${Math.round(fc.daysOfCover)} days of cover`
                                  : ""}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                    {!data.lowStock.length && (
                      <p className="text-sm text-muted-foreground">
                        No low-stock alerts in this scope.
                      </p>
                    )}
                    <Link
                      className="mt-3 inline-block text-sm text-primary underline"
                      href="/inventory"
                    >
                      Open inventory
                    </Link>
                  </CardContent>
                </Card>
                {data.comparisonAvailable && (
                  <Card>
                    <CardHeader>
                      <CardTitle>Branch comparison</CardTitle>
                      <CardDescription>
                        Net sales across all authorized branches, regardless of the
                        selected branch filter.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      <ul className="divide-y text-sm">
                        {data.branchComparison.map((row) => (
                          <li
                            className="flex justify-between gap-3 py-2"
                            key={row.branchId}
                          >
                            <span>{row.branchName}</span>
                            <span className="shrink-0 tabular-nums">
                              {money(row.netSalesMinor)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </CardContent>
                  </Card>
                )}
              </div>
            </>
          )}
        </section>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Your branch workspace</CardTitle>
            <CardDescription>
              Record sales, process returns, and check available inventory using the
              modules below.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      <section aria-labelledby="module-directory-heading" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2
            id="module-directory-heading"
            className="text-lg font-semibold tracking-tight text-foreground"
          >
            Authorized Module Directory
          </h2>
          <span className="text-xs text-muted-foreground">
            {visibleModules.length} accessible modules for {ROLE_LABELS[context.role]}
          </span>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {visibleModules.map((item) => (
            <Card key={item.href} size="sm" className="justify-between">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base">{item.label}</CardTitle>
                </div>
                <CardDescription className="line-clamp-3 text-xs leading-relaxed">
                  {item.description}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link
                  href={item.href}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  <span>Open {item.label}</span>
                  <ArrowRight className="size-3.5" aria-hidden="true" />
                </Link>
              </CardContent>
            </Card>
          ))}
        </div>
      </section>
    </div>
  );
}
