import Link from "next/link";
import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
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

function formatAuditTimestamp(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "UTC",
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(date);
  }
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
  const orgTimezone = access.context.organization.timezone;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
            Audit Activity
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-muted-foreground">
            Append-only audit history scoped to your organization and branch access in{" "}
            <span className="font-mono text-xs text-foreground">{orgTimezone}</span>.
          </p>
        </div>
        <Badge variant="outline" className="ep-tabular">
          {totalCount} entr{totalCount === 1 ? "y" : "ies"} visible
        </Badge>
      </header>

      <section aria-label="Audit entries" className="space-y-4">
        <form
          method="get"
          className="flex flex-col gap-3 rounded-xl border border-border bg-raised/60 p-3 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            <Label
              htmlFor="audit-action-filter"
              className="shrink-0 text-xs font-medium text-muted-foreground"
            >
              Action Filter
            </Label>
            <Input
              id="audit-action-filter"
              name="action"
              defaultValue={actionFilter}
              placeholder="e.g. proposal. or goods_receipt"
              className="sm:max-w-sm"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="outline">
              Filter
            </Button>
            {actionFilter ? (
              <Link
                href="/activity"
                className="inline-flex h-11 items-center justify-center rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:h-9"
              >
                Clear
              </Link>
            ) : null}
          </div>
        </form>

        {entries.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-raised/40 px-4 py-10 text-center text-sm text-muted-foreground">
            No audit entries match this filter.
          </div>
        ) : (
          <div className="overflow-hidden rounded-xl border border-border bg-surface px-4">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead>Timestamp</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Entity</TableHead>
                  <TableHead>Actor &amp; Scope</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entries.map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell className="font-mono text-xs whitespace-nowrap text-muted-foreground">
                      {formatAuditTimestamp(entry.created_at, orgTimezone)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant="outline" className="font-mono">
                        {entry.action}
                      </Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <span className="text-sm text-foreground">{entry.entity_type}</span>{" "}
                      <span className="font-mono text-xs text-muted-foreground">
                        {entry.entity_id.slice(0, 8)}…
                      </span>
                    </TableCell>
                    <TableCell className="min-w-48">
                      <span className="block text-sm font-medium text-foreground">
                        {entry.actor_id
                          ? (actorMap.get(entry.actor_id) ?? entry.actor_id.slice(0, 8))
                          : "System"}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {ROLE_LABELS[entry.actor_role as UserRole] ?? entry.actor_role}
                        {entry.branch_id
                          ? ` · ${branchCodes.get(entry.branch_id) ?? "branch"}`
                          : ""}
                      </span>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {totalPages > 1 ? (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 text-sm">
            <a
              className="inline-flex h-9 items-center rounded-lg border border-input bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:border-[#b9c3ce] hover:bg-raised aria-disabled:pointer-events-none aria-disabled:opacity-45 sm:h-8"
              aria-disabled={page <= 1}
              tabIndex={page <= 1 ? -1 : undefined}
              href={`/activity?${new URLSearchParams({
                ...(actionFilter ? { action: actionFilter } : {}),
                page: String(Math.max(1, page - 1)),
              }).toString()}`}
            >
              Previous
            </a>
            <span className="text-xs text-muted-foreground ep-tabular">
              Page {page} of {totalPages}
            </span>
            <a
              className="inline-flex h-9 items-center rounded-lg border border-input bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:border-[#b9c3ce] hover:bg-raised aria-disabled:pointer-events-none aria-disabled:opacity-45 sm:h-8"
              aria-disabled={page >= totalPages}
              tabIndex={page >= totalPages ? -1 : undefined}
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
