import { DailyReviewPanel } from "@/components/review/daily-review-panel";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireAuthorizedContext } from "@/lib/auth/context";

export const dynamic = "force-dynamic";

export default async function ReviewPage() {
  const auth = await requireAuthorizedContext({ capability: "reports:view" });
  if (!auth.ok) {
    return (
      <div className="space-y-6">
        <Card className="border-negative-border">
          <CardHeader>
            <CardTitle className="text-negative">Daily review unavailable</CardTitle>
          </CardHeader>
          <CardContent role="alert">
            <p className="text-sm text-foreground">{auth.error.message}</p>
            <p className="mt-2 font-mono text-xs text-muted-foreground">
              Code: {auth.error.code}
            </p>
          </CardContent>
        </Card>
      </div>
    );
  }

  const { context } = auth;
  const activeScopeSummary =
    context.activeBranchId === "all"
      ? `All authorized branches (${context.eligibleBranches.length})`
      : (() => {
          const branch = context.eligibleBranches.find(
            (b) => b.id === context.activeBranchId,
          );
          return branch ? `${branch.code} · ${branch.name}` : "Authorized branch";
        })();

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Daily review
        </h1>
        <p className="text-sm text-muted-foreground">
          {context.organization.name} · {context.organization.timezone} · Manual exception
          &amp; summary check
        </p>
      </header>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <DailyReviewPanel timezone={context.organization.timezone} />

        <aside className="min-w-0">
          <Card>
            <CardHeader className="border-b border-rule">
              <CardTitle>Review Checklist &amp; Scope</CardTitle>
              <CardDescription>
                Tenant context and manual-only review controls.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <dl className="divide-y divide-rule text-sm">
                <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                  <dt className="shrink-0 text-muted-foreground">Organization</dt>
                  <dd className="min-w-0 text-right font-medium break-words text-foreground">
                    {context.organization.name}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                  <dt className="shrink-0 text-muted-foreground">Timezone</dt>
                  <dd className="min-w-0 text-right font-mono text-xs break-words text-foreground">
                    {context.organization.timezone}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                  <dt className="shrink-0 text-muted-foreground">Branch scope</dt>
                  <dd className="min-w-0 text-right break-words text-foreground">
                    {activeScopeSummary}
                  </dd>
                </div>
                <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                  <dt className="shrink-0 text-muted-foreground">Execution</dt>
                  <dd className="text-right font-medium text-foreground">Manual only</dd>
                </div>
              </dl>

              <div className="space-y-2 rounded-lg border border-border bg-raised p-3.5">
                <p className="text-xs font-semibold text-foreground">
                  Manual-only governance
                </p>
                <ul className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
                  <li>
                    Runs strictly on demand with no background schedules or automated
                    approvals.
                  </li>
                  <li>
                    Checks reorder-threshold alerts, 7-day net sales, and pending queues.
                  </li>
                  <li>
                    Read-only summary; act on flagged exceptions directly in Inventory,
                    Transfers, or Procurement.
                  </li>
                </ul>
              </div>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}
