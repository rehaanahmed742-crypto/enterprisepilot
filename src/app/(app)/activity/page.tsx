import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requireRouteAccess } from "@/lib/auth/context";
import { ROLE_LABELS, type UserRole } from "@/types/database";

export const dynamic = "force-dynamic";

interface ActivitySearchParams {
  action?: string | string[];
  page?: string | string[];
}

function singleParam(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? "") : (val ?? "");
}

export default async function ActivityPage(
  props: {
    searchParams?: Promise<ActivitySearchParams>;
  } = {},
) {
  const access = await requireRouteAccess("/activity");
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
        routeLabel="Activity"
        role={access.context.role}
        requiredSummary="Scoped audit history is restricted to Organization Admin, Branch Manager, Procurement Manager, and Read-Only Analyst roles (Sales Staff denied)."
      />
    );
  }

  const sp = props.searchParams ? await props.searchParams : {};
  const actionFilter = singleParam(sp.action).trim();
  const parsedPage = Number.parseInt(singleParam(sp.page), 10);
  const page = Number.isInteger(parsedPage) && parsedPage >= 1 ? parsedPage : 1;
  const pageSize = 20;
  const offset = (page - 1) * pageSize;

  let query = access.supabase
    .from("audit_logs")
    .select(
      "id, action, entity_type, entity_id, actor_id, actor_role, branch_id, created_at",
      {
        count: "exact",
      },
    )
    .eq("organization_id", access.context.organization.id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (actionFilter) {
    query = query.ilike("action", `%${actionFilter}%`);
  }
  const { data: rows, count, error } = await query.range(offset, offset + pageSize - 1);
  if (error) {
    throw new Error(`Failed loading audit history: ${error.message}`);
  }

  const entries = rows ?? [];
  const totalCount = count ?? entries.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const actorIds = [
    ...new Set(entries.map((e) => e.actor_id).filter((v): v is string => Boolean(v))),
  ];
  const actorMap = new Map<string, string>();
  if (actorIds.length > 0) {
    const { data: profiles } = await access.supabase
      .from("user_profiles")
      .select("id, full_name, email")
      .in("id", actorIds);
    for (const profile of profiles ?? []) {
      actorMap.set(profile.id, `${profile.full_name} (${profile.email})`);
    }
  }

  const branchCodes = new Map(access.context.eligibleBranches.map((b) => [b.id, b.code]));

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Audit Activity
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
          Append-only audit history scoped to your organization and branch access.{" "}
          {totalCount} entr{totalCount === 1 ? "y" : "ies"} visible.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Filter history</CardTitle>
        </CardHeader>
        <CardContent>
          <form method="get" className="flex flex-wrap items-end gap-2">
            <div className="min-w-56 flex-1 space-y-1.5">
              <Label htmlFor="audit-action-filter">Action Filter</Label>
              <Input
                id="audit-action-filter"
                name="action"
                defaultValue={actionFilter}
                placeholder="e.g. proposal. or goods_receipt"
              />
            </div>
            <Button type="submit" variant="outline">
              Filter
            </Button>
          </form>
        </CardContent>
      </Card>

      <section aria-label="Audit entries" className="space-y-2">
        {entries.length === 0 ? (
          <p className="rounded-md border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
            No audit entries match this filter.
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {entries.map((entry) => (
              <li
                key={entry.id}
                className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm"
              >
                <span className="font-mono text-xs text-muted-foreground">
                  {new Date(entry.created_at).toLocaleString()}
                </span>
                <Badge variant="outline">{entry.action}</Badge>
                <span className="text-xs text-muted-foreground">
                  {entry.entity_type} {entry.entity_id.slice(0, 8)}…
                </span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {entry.actor_id
                    ? (actorMap.get(entry.actor_id) ?? entry.actor_id.slice(0, 8))
                    : "system"}{" "}
                  · {ROLE_LABELS[entry.actor_role as UserRole] ?? entry.actor_role}
                  {entry.branch_id
                    ? ` · ${branchCodes.get(entry.branch_id) ?? "branch"}`
                    : ""}
                </span>
              </li>
            ))}
          </ul>
        )}

        {totalPages > 1 ? (
          <div className="flex items-center justify-between text-sm">
            <a
              className="inline-flex h-8 items-center rounded-md border border-input px-3 text-xs aria-disabled:pointer-events-none aria-disabled:opacity-50"
              aria-disabled={page <= 1}
              href={`/activity?${new URLSearchParams({
                ...(actionFilter ? { action: actionFilter } : {}),
                page: String(Math.max(1, page - 1)),
              }).toString()}`}
            >
              Previous
            </a>
            <span className="text-xs text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <a
              className="inline-flex h-8 items-center rounded-md border border-input px-3 text-xs aria-disabled:pointer-events-none aria-disabled:opacity-50"
              aria-disabled={page >= totalPages}
              href={`/activity?${new URLSearchParams({
                ...(actionFilter ? { action: actionFilter } : {}),
                page: String(Math.min(totalPages, page + 1)),
              }).toString()}`}
            >
              Next
            </a>
          </div>
        ) : null}
      </section>
    </div>
  );
}
