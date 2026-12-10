import {
  RouteAccessDenied,
  WorkspaceAccessDenied,
} from "@/components/auth/access-denied-card";
import {
  OrgAdminSettingsControls,
  type SettingsBranchItem,
  type SettingsMembershipItem,
} from "@/components/settings/org-admin-controls";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireRouteAccess } from "@/lib/auth/context";
import { canManageOrganizationSettings } from "@/lib/auth/permissions";
import { ROLE_LABELS } from "@/types/database";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const access = await requireRouteAccess("/settings");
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
        routeLabel="Settings"
        role={access.context.role}
        requiredSummary="Settings requires the org:view capability, which every active workspace role holds. Your role does not currently grant it."
      />
    );
  }

  const { context, supabase } = access;
  const isOrgAdmin = canManageOrganizationSettings(context.role);

  let orgBranches: SettingsBranchItem[] = [];
  let orgMemberships: SettingsMembershipItem[] = [];

  if (isOrgAdmin) {
    // Profiles first, scoped to this org's membership user_ids only.
    // Server-side tenant scoping already limits rows; the explicit .in()
    // acts as defense-in-depth and bounds the fetch.
    const memberUserIdsRes = await supabase
      .from("organization_memberships")
      .select("user_id")
      .eq("organization_id", context.organization.id);
    const memberUserIds = (memberUserIdsRes.data ?? []).map((m) => m.user_id);

    const [branchesRes, membershipsRes, profilesRes, assignmentsRes] = await Promise.all([
      supabase
        .from("branches")
        .select("id, code, name, is_active")
        .eq("organization_id", context.organization.id)
        .order("code", { ascending: true }),
      supabase
        .from("organization_memberships")
        .select("id, user_id, role, is_active")
        .eq("organization_id", context.organization.id)
        .order("role", { ascending: true }),
      memberUserIds.length > 0
        ? supabase
            .from("user_profiles")
            .select("id, email, full_name")
            .in("id", memberUserIds)
        : Promise.resolve({ data: [], error: null }),
      supabase
        .from("member_branch_assignments")
        .select("membership_id, branch_id")
        .eq("organization_id", context.organization.id),
    ]);

    orgBranches = (branchesRes.data ?? []).map((b) => ({
      id: b.id,
      code: b.code,
      name: b.name,
      isActive: b.is_active,
    }));

    const branchCodeById = new Map(orgBranches.map((b) => [b.id, b.code]));
    const profileById = new Map((profilesRes.data ?? []).map((p) => [p.id, p]));
    const branchIdsByMembership = new Map<string, string[]>();
    const branchCodesByMembership = new Map<string, string[]>();

    for (const row of assignmentsRes.data ?? []) {
      const code = branchCodeById.get(row.branch_id);
      if (!code) continue;
      const ids = branchIdsByMembership.get(row.membership_id) ?? [];
      ids.push(row.branch_id);
      branchIdsByMembership.set(row.membership_id, ids);

      const codes = branchCodesByMembership.get(row.membership_id) ?? [];
      codes.push(code);
      branchCodesByMembership.set(row.membership_id, codes);
    }

    orgMemberships = (membershipsRes.data ?? []).map((m) => {
      const profile = profileById.get(m.user_id);
      return {
        id: m.id,
        userId: m.user_id,
        role: m.role,
        isActive: m.is_active,
        email: profile?.email ?? m.user_id,
        fullName: profile?.full_name ?? "Member",
        branchIds: branchIdsByMembership.get(m.id) ?? [],
        branchCodes: (branchCodesByMembership.get(m.id) ?? []).sort(),
      };
    });
  }

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
          Organization &amp; Access Settings
        </h1>
        <p className="text-sm text-muted-foreground">
          Tenant metadata, reporting defaults, and access directory.
        </p>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader className="border-b border-rule">
            <CardTitle>Organization Profile</CardTitle>
            <CardDescription>Tenant metadata and reporting defaults</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-rule text-sm">
              <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                <dt className="shrink-0 text-muted-foreground">Organization</dt>
                <dd className="min-w-0 text-right font-medium break-words text-foreground">
                  {context.organization.name}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <dt className="shrink-0 text-muted-foreground">Slug</dt>
                <dd className="min-w-0 font-mono text-xs break-words text-foreground sm:text-right">
                  {context.organization.slug}
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                <dt className="shrink-0 text-muted-foreground">Currency</dt>
                <dd className="text-right text-foreground ep-tabular">
                  {context.organization.currencyCode} (
                  {context.organization.currencyMinorUnits} decimals)
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                <dt className="shrink-0 text-muted-foreground">Reporting Timezone</dt>
                <dd className="min-w-0 text-right font-mono text-xs break-words text-foreground">
                  {context.organization.timezone}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>

        <Card className="min-w-0">
          <CardHeader className="border-b border-rule">
            <CardTitle>Your Membership &amp; Scope</CardTitle>
            <CardDescription>Revalidated on each request</CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y divide-rule text-sm">
              <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                <dt className="shrink-0 text-muted-foreground">Member</dt>
                <dd className="min-w-0 text-right font-medium break-words text-foreground">
                  {context.user.fullName}
                </dd>
              </div>
              <div className="flex flex-col gap-0.5 py-2.5 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <dt className="shrink-0 text-muted-foreground">Email</dt>
                <dd className="min-w-0 font-mono text-xs break-words text-foreground sm:text-right">
                  {context.user.email}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                <dt className="shrink-0 text-muted-foreground">Assigned Role</dt>
                <dd>
                  <Badge variant="secondary">{ROLE_LABELS[context.role]}</Badge>
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 py-2.5 first:pt-0 last:pb-0">
                <dt className="shrink-0 text-muted-foreground">Eligible Branches</dt>
                <dd className="min-w-0 text-right font-mono text-xs break-words text-foreground">
                  {context.eligibleBranches.map((b) => b.code).join(", ") || "None"}
                </dd>
              </div>
            </dl>
          </CardContent>
        </Card>
      </div>

      {!isOrgAdmin ? (
        <Card className="border-negative-border">
          <CardHeader className="border-b border-rule">
            <CardTitle className="text-negative">
              Membership &amp; Branch Administration Restricted
            </CardTitle>
            <CardDescription>
              Access denied for {ROLE_LABELS[context.role]}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-sm leading-relaxed text-muted-foreground">
              Only an active Organization Administrator can inspect the organization
              directory or manage branches and memberships.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-6">
          <OrgAdminSettingsControls branches={orgBranches} memberships={orgMemberships} />

          <Card className="min-w-0">
            <CardHeader className="border-b border-rule">
              <CardTitle>Organization Branches ({orgBranches.length})</CardTitle>
              <CardDescription>
                Active and inactive branches configured for this organization.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="divide-y divide-rule text-sm">
                {orgBranches.map((branch) => (
                  <div
                    key={branch.id}
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-xs font-semibold text-foreground">
                        {branch.code}
                      </span>{" "}
                      <span className="text-foreground">{branch.name}</span>
                    </div>
                    <Badge variant={branch.isActive ? "positive" : "outline"}>
                      {branch.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader className="border-b border-rule">
              <CardTitle>Organization Memberships ({orgMemberships.length})</CardTitle>
              <CardDescription>
                Scoped to {context.organization.name}. Role and branch updates protect the
                last active administrator.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="divide-y divide-rule text-sm">
                {orgMemberships.map((member) => (
                  <div
                    key={member.id}
                    className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="font-medium break-words text-foreground">
                        {member.fullName}
                      </p>
                      <p className="font-mono text-xs break-words text-muted-foreground">
                        {member.email}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{ROLE_LABELS[member.role]}</Badge>
                      <Badge variant="outline" className="font-mono">
                        {member.branchCodes.length > 0
                          ? member.branchCodes.join(", ")
                          : "Org-wide"}
                      </Badge>
                      <Badge variant={member.isActive ? "positive" : "destructive"}>
                        {member.isActive ? "Active" : "Inactive"}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}
