import type * as React from "react";
import Link from "next/link";
import {
  ArrowLeftRight,
  ArrowRight,
  Boxes,
  ClipboardCheck,
  ClipboardList,
  Download,
  History,
  LayoutGrid,
  ReceiptText,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { NetSalesChart } from "@/components/reporting/net-sales-chart";
import { HealthCheckPanel } from "@/components/shell/health-check-panel";
import { SavedReports } from "@/components/shell/saved-reports";
import { StatusMessage } from "@/components/shell/status-message";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { requireRouteAccess } from "@/lib/auth/context";
import { canAccessRoute, hasCapability } from "@/lib/auth/permissions";
import { PRIMARY_NAV_ITEMS, type NavIconKey } from "@/lib/navigation";
import { forecastStock } from "@/lib/reporting/forecast";
import { loadReportingDashboard, recentReportDates } from "@/lib/services/reporting";
import { cn } from "@/lib/utils";
import { ROLE_LABELS } from "@/types/database";

export const dynamic = "force-dynamic";

const MODULE_ICONS: Record<NavIconKey, React.ComponentType<{ className?: string }>> = {
  overview: LayoutGrid,
  inventory: Boxes,
  transfers: ArrowLeftRight,
  procurement: ClipboardList,
  sales: ReceiptText,
  intelligence: Sparkles,
  approvals: ShieldCheck,
  activity: History,
  review: ClipboardCheck,
  settings: SlidersHorizontal,
};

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

  const chartPoints = data
    ? data.dailyTrend.map((point) => ({
        saleDate: point.saleDate,
        netSalesMinor: point.netSalesMinor,
        formattedNetSales: money(point.netSalesMinor),
      }))
    : [];

  const maxBestSellerUnits = data
    ? Math.max(1, ...data.bestSellers.map((row) => row.unitsSold))
    : 1;
  const maxBranchNetMinor = data
    ? Math.max(1, ...data.branchComparison.map((row) => Math.max(0, row.netSalesMinor)))
    : 1;

  const totalPendingOps = data?.pendingOperations
    ? data.pendingOperations.pendingTransfers +
      data.pendingOperations.pendingPurchaseOrders
    : 0;

  return (
    <div className="space-y-6">
      <section className="border-b border-rule pb-5">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-[26px]">
          EnterprisePilot Operations Workbench
        </h1>
        <p className="mt-1.5 max-w-3xl text-sm leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground">{context.organization.name}</span>
          {" · "}
          <span>{activeScopeSummary}</span>
          {" · "}
          <span className="font-mono text-xs text-faint">
            {context.organization.currencyCode} · {context.organization.timezone}
          </span>
        </p>
        <p className="mt-1 break-words text-xs text-muted-foreground">
          Signed in as{" "}
          <span className="font-medium text-foreground">{context.user.fullName}</span> (
          {context.user.email}) · {ROLE_LABELS[context.role]}
        </p>
      </section>

      {report ? (
        <section aria-label="Business reports" className="space-y-4">
          <div className="space-y-3 rounded-xl border border-border bg-raised/50 p-3.5 sm:p-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
              <form
                className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end"
                method="get"
              >
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span className="block">From date</span>
                  <Input
                    type="date"
                    name="startDate"
                    defaultValue={dates.startDate}
                    required
                    className="w-full bg-surface sm:w-40"
                  />
                </label>
                <label className="space-y-1 text-xs font-medium text-muted-foreground">
                  <span className="block">Through date</span>
                  <Input
                    type="date"
                    name="endDate"
                    defaultValue={dates.endDate}
                    required
                    className="w-full bg-surface sm:w-40"
                  />
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit">Update reports</Button>
                  {data && (
                    <a
                      className={cn(buttonVariants({ variant: "outline" }))}
                      href={`/api/reports/export?${exportQuery}`}
                    >
                      <Download className="size-4" aria-hidden="true" />
                      <span>Download CSV</span>
                    </a>
                  )}
                </div>
              </form>
              <p className="text-xs text-faint">
                Inclusive dates in {context.organization.timezone}. Stock and pending work
                reflect current state.
              </p>
            </div>

            <div className="border-t border-rule pt-3">
              <SavedReports startDate={dates.startDate} endDate={dates.endDate} />
            </div>
          </div>

          {!report.ok && (
            <StatusMessage
              tone="error"
              message={`Reports could not be loaded: ${report.message}`}
            />
          )}

          {data && (
            <>
              <div className="grid grid-cols-1 gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-2 lg:grid-cols-4">
                <div className="bg-card px-5 py-4">
                  <p className="text-xs font-medium text-muted-foreground">Gross sales</p>
                  <p className="mt-2 text-[28px] leading-none font-semibold tracking-tight text-foreground ep-tabular">
                    {money(data.salesSummary.grossSalesMinor)}
                  </p>
                  <p className="mt-2 text-xs text-faint ep-tabular">
                    {rangeDays}-day window
                  </p>
                </div>

                <div className="bg-card px-5 py-4">
                  <p className="text-xs font-medium text-muted-foreground">Returns</p>
                  <p className="mt-2 text-[28px] leading-none font-normal tracking-tight text-foreground ep-tabular">
                    {money(data.salesSummary.returnsMinor)}
                  </p>
                  <p className="mt-2 text-xs text-faint ep-tabular">
                    {data.salesSummary.grossSalesMinor > 0
                      ? `${((data.salesSummary.returnsMinor / data.salesSummary.grossSalesMinor) * 100).toFixed(1)}% of gross`
                      : "No gross volume"}
                  </p>
                </div>

                <div className="bg-card px-5 py-4">
                  <p className="text-xs font-medium text-muted-foreground">Net sales</p>
                  <p className="mt-2 text-[28px] leading-none font-semibold tracking-tight text-brand ep-tabular">
                    {money(data.salesSummary.netSalesMinor)}
                  </p>
                  <p className="mt-2 text-xs text-faint">Gross less returns</p>
                </div>

                <div className="bg-card px-5 py-4">
                  <p className="text-xs font-medium text-muted-foreground">
                    Low-stock rows
                  </p>
                  <p
                    className={cn(
                      "mt-2 text-[28px] leading-none font-semibold tracking-tight ep-tabular",
                      data.lowStock.length > 0 ? "text-warning" : "text-foreground",
                    )}
                  >
                    {data.lowStock.length}
                  </p>
                  <p className="mt-2 text-xs text-faint">
                    {data.lowStock.length === 0
                      ? "All SKUs above threshold"
                      : "At or below reorder threshold"}
                  </p>
                </div>
              </div>

              {data.pendingOperations && (
                <div className="flex flex-col gap-2.5 rounded-xl border border-border bg-raised/60 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full",
                        totalPendingOps > 0 ? "bg-warning" : "bg-positive",
                      )}
                    />
                    <span className="text-xs font-medium text-muted-foreground">
                      Across the organization:
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href="/transfers"
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-[#b9c3ce] hover:bg-raised"
                    >
                      <span className="font-semibold ep-tabular">
                        {data.pendingOperations.pendingTransfers}
                      </span>
                      <span>pending transfers</span>
                      <ArrowRight
                        className="size-3 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                    <Link
                      href="/procurement"
                      className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-[#b9c3ce] hover:bg-raised"
                    >
                      <span className="font-semibold ep-tabular">
                        {data.pendingOperations.pendingPurchaseOrders}
                      </span>
                      <span>pending purchase orders</span>
                      <ArrowRight
                        className="size-3 text-muted-foreground"
                        aria-hidden="true"
                      />
                    </Link>
                  </div>
                </div>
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
                    <ul className="divide-y divide-rule text-sm">
                      {visibleModules.slice(0, 4).map((item) => (
                        <li
                          className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                          key={item.href}
                        >
                          <Link
                            className="font-medium text-brand hover:underline"
                            href={item.href}
                          >
                            {item.label}
                          </Link>
                          <span className="text-xs text-muted-foreground">
                            {item.description}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </CardContent>
                </Card>
              )}

              <div className="grid items-start gap-4 lg:grid-cols-12">
                <Card className="min-w-0 lg:col-span-7">
                  <CardHeader>
                    <CardTitle>Daily net sales</CardTitle>
                    <CardDescription>
                      Returns are counted on their return date. Net sales is revenue, not
                      profit.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <NetSalesChart
                      points={chartPoints}
                      currencyCode={context.organization.currencyCode}
                      currencyMinorUnits={context.organization.currencyMinorUnits}
                    />
                    {data.dailyTrend.length > 0 ? (
                      <div className="max-h-56 overflow-y-auto border-t border-rule pt-2">
                        <Table>
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead>Date</TableHead>
                              <TableHead className="text-right">Net sales</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {data.dailyTrend.map((point) => (
                              <TableRow key={point.saleDate}>
                                <TableCell className="py-2 font-mono text-xs text-muted-foreground">
                                  {point.saleDate}
                                </TableCell>
                                <TableCell className="py-2 text-right font-medium ep-tabular">
                                  {money(point.netSalesMinor)}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    ) : (
                      <p className="border-t border-rule pt-3 text-xs text-muted-foreground">
                        No sales recorded for this period.
                      </p>
                    )}
                  </CardContent>
                </Card>

                <div className="min-w-0 space-y-4 lg:col-span-5">
                  <Card>
                    <CardHeader>
                      <CardTitle>Best sellers</CardTitle>
                      <CardDescription>
                        Products ranked by units sold in the selected period.
                      </CardDescription>
                    </CardHeader>
                    <CardContent>
                      {data.bestSellers.length > 0 ? (
                        <ul className="space-y-2">
                          {data.bestSellers.map((row) => {
                            const widthPct = Math.max(
                              4,
                              Math.round((row.unitsSold / maxBestSellerUnits) * 100),
                            );
                            return (
                              <li
                                key={row.productId}
                                className="relative overflow-hidden rounded-lg border border-rule bg-surface px-3 py-2"
                              >
                                <div
                                  aria-hidden="true"
                                  className="pointer-events-none absolute inset-y-0 left-0 bg-brand/10"
                                  style={{ width: `${widthPct}%` }}
                                />
                                <div className="relative flex items-center justify-between gap-3 text-sm">
                                  <div className="min-w-0 truncate">
                                    <span className="font-medium text-foreground">
                                      {row.name}
                                    </span>
                                    <span className="ml-1.5 font-mono text-xs text-faint">
                                      {row.sku}
                                    </span>
                                  </div>
                                  <span className="shrink-0 font-medium text-foreground ep-tabular">
                                    {row.unitsSold} units
                                  </span>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          No product sales in this period.
                        </p>
                      )}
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
                        {data.branchComparison.length > 0 ? (
                          <ul className="space-y-2">
                            {data.branchComparison.map((row) => {
                              const widthPct =
                                row.netSalesMinor > 0
                                  ? Math.max(
                                      4,
                                      Math.round(
                                        (row.netSalesMinor / maxBranchNetMinor) * 100,
                                      ),
                                    )
                                  : 0;
                              return (
                                <li
                                  key={row.branchId}
                                  className="relative overflow-hidden rounded-lg border border-rule bg-surface px-3 py-2"
                                >
                                  <div
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-y-0 left-0 bg-brand/10"
                                    style={{ width: `${widthPct}%` }}
                                  />
                                  <div className="relative flex items-center justify-between gap-3 text-sm">
                                    <div className="min-w-0 truncate">
                                      <span className="font-medium text-foreground">
                                        {row.branchName}
                                      </span>
                                      <span className="ml-1.5 font-mono text-xs text-faint">
                                        {row.branchCode}
                                      </span>
                                    </div>
                                    <span className="shrink-0 font-medium text-foreground ep-tabular">
                                      {money(row.netSalesMinor)}
                                    </span>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        ) : (
                          <p className="text-sm text-muted-foreground">
                            No branch sales comparison data available.
                          </p>
                        )}
                      </CardContent>
                    </Card>
                  )}
                </div>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle>Stock attention</CardTitle>
                  <CardDescription>
                    Available stock at or below the reorder threshold.
                  </CardDescription>
                  <CardAction>
                    <Link
                      href="/inventory"
                      className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"
                    >
                      <span>Open inventory</span>
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  </CardAction>
                </CardHeader>
                <CardContent>
                  {data.lowStock.length > 0 ? (
                    <ul className="divide-y divide-rule">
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
                        const ratioPct =
                          row.reorderThreshold > 0
                            ? Math.min(
                                100,
                                Math.max(
                                  0,
                                  Math.round(
                                    (row.availableQty / row.reorderThreshold) * 100,
                                  ),
                                ),
                              )
                            : 0;
                        const trackFill =
                          row.availableQty === 0
                            ? "bg-negative"
                            : fc.willStockOutBeforeDelivery || ratioPct <= 50
                              ? "bg-warning"
                              : "bg-brand";

                        return (
                          <li
                            key={`${row.branchId}-${row.productId}`}
                            className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="flex min-w-0 items-center gap-2.5 text-sm">
                              <span className="shrink-0 rounded border border-border bg-raised px-1.5 py-0.5 font-mono text-xs font-medium text-foreground">
                                {row.branchCode}
                              </span>
                              <div className="min-w-0 truncate">
                                <span className="font-medium text-foreground">
                                  {row.name}
                                </span>
                                <span className="ml-1.5 font-mono text-xs text-faint">
                                  {row.sku}
                                </span>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-3 sm:shrink-0">
                              <div className="flex items-center gap-2">
                                <div
                                  aria-hidden="true"
                                  className="h-1.5 w-24 overflow-hidden rounded-full bg-muted sm:w-28"
                                >
                                  <div
                                    className={cn("h-full rounded-full", trackFill)}
                                    style={{ width: `${ratioPct}%` }}
                                  />
                                </div>
                                <span className="text-xs font-medium text-foreground ep-tabular">
                                  {row.availableQty} / {row.reorderThreshold}
                                </span>
                              </div>
                              <span className="text-xs text-muted-foreground ep-tabular">
                                {fc.insufficientHistory
                                  ? "insufficient sales history"
                                  : fc.daysOfCover !== null
                                    ? `~${Math.round(fc.daysOfCover)} days of cover`
                                    : "no recent sales"}
                              </span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      No low-stock alerts in this scope.
                    </p>
                  )}
                </CardContent>
              </Card>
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="module-directory-heading"
            className="text-lg font-semibold tracking-tight text-foreground"
          >
            Authorized Module Directory
          </h2>
          <span className="text-xs text-muted-foreground">
            {visibleModules.length} accessible module
            {visibleModules.length === 1 ? "" : "s"} for {ROLE_LABELS[context.role]}
          </span>
        </div>

        <div
          className={cn(
            "grid min-w-0 gap-3",
            visibleModules.length >= 5
              ? "sm:grid-cols-2 lg:grid-cols-3"
              : "sm:grid-cols-2",
          )}
        >
          {visibleModules.map((item) => {
            const Icon = MODULE_ICONS[item.id];
            return (
              <Link
                key={item.href}
                href={item.href}
                className="group flex flex-col justify-between gap-2.5 rounded-xl border border-border bg-card p-4 transition-[border-color,background-color] duration-150 hover:border-[#b9c3ce] hover:bg-raised/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Icon className="size-4 shrink-0 text-brand" aria-hidden="true" />
                    <span className="truncate text-sm font-semibold text-foreground">
                      {item.label}
                    </span>
                  </div>
                  <ArrowRight
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-brand"
                    aria-hidden="true"
                  />
                </div>
                <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                  {item.description}
                </p>
              </Link>
            );
          })}
        </div>
      </section>

      <HealthCheckPanel />
    </div>
  );
}
