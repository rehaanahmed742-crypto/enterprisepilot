import { Building2, ShieldBan, ShieldCheck, Users } from "lucide-react";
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
    // RLS (shares_organization_with) already limits rows server-side; the
    // explicit .in() is defense-in-depth and bounds the fetch.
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            Organization &amp; Access Settings
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live session context, organization metadata, and role-governed directory.
          </p>
        </div>
        <Badge variant="outline">Live Auth &amp; RLS</Badge>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <Building2 className="size-4 text-primary" aria-hidden="true" />
              <CardTitle>Organization Profile</CardTitle>
            </div>
            <CardDescription>Tenant metadata enforced by RLS</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Organization</span>
              <span className="font-medium">{context.organization.name}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Slug</span>
              <span className="font-mono text-xs">{context.organization.slug}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Currency</span>
              <span>
                {context.organization.currencyCode} (
                {context.organization.currencyMinorUnits} decimals)
              </span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Reporting Timezone</span>
              <span>{context.organization.timezone}</span>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-primary" aria-hidden="true" />
              <CardTitle>Your Membership &amp; Scope</CardTitle>
            </div>
            <CardDescription>Revalidated live on each request</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Member</span>
              <span className="font-medium">{context.user.fullName}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Email</span>
              <span className="font-mono text-xs">{context.user.email}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Assigned Role</span>
              <Badge variant="secondary">{ROLE_LABELS[context.role]}</Badge>
            </div>
            <div className="flex justify-between gap-4">
              <span className="text-muted-foreground">Eligible Branches</span>
              <span className="text-right">
                {context.eligibleBranches.map((b) => b.code).join(", ") || "None"}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>

      {!isOrgAdmin ? (
        <Card className="border-destructive/30">
          <CardHeader>
            <div className="flex items-center gap-2 text-destructive">
              <ShieldBan className="size-4" aria-hidden="true" />
              <CardTitle>Membership &amp; Branch Administration Restricted</CardTitle>
            </div>
            <CardDescription>
              Access Denied for {ROLE_LABELS[context.role]}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">
              Only an active Organization Administrator can inspect full organization
              memberships or invoke membership and branch management RPCs.
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          <OrgAdminSettingsControls branches={orgBranches} memberships={orgMemberships} />
          <Card>
            <CardHeader>
              <CardTitle>Organization Branches ({orgBranches.length})</CardTitle>
              <CardDescription>
                Managed transactionally via <code>fn_upsert_branch</code>; direct table
                writes are revoked.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="divide-y divide-border text-sm">
                {orgBranches.map((branch) => (
                  <div
                    key={branch.id}
                    className="flex items-center justify-between gap-3 py-2"
                  >
                    <div>
                      <span className="font-mono text-xs font-semibold">
                        {branch.code}
                      </span>{" "}
                      <span className="text-foreground">{branch.name}</span>
                    </div>
                    <Badge variant={branch.isActive ? "default" : "outline"}>
                      {branch.isActive ? "Active" : "Inactive"}
                    </Badge>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex items-center gap-2">
                <Users className="size-4 text-primary" aria-hidden="true" />
                <CardTitle>Organization Memberships ({orgMemberships.length})</CardTitle>
              </div>
              <CardDescription>
                Scoped to {context.organization.name}. Role and branch assignments execute
                through <code>fn_manage_membership</code> with last-admin protection.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="divide-y divide-border text-sm">
                {orgMemberships.map((member) => (
                  <div
                    key={member.id}
                    className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-foreground">
                        {member.fullName}
                      </p>
                      <p className="truncate font-mono text-xs text-muted-foreground">
                        {member.email}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">{ROLE_LABELS[member.role]}</Badge>
                      <Badge variant="outline">
                        {member.branchCodes.length > 0
                          ? member.branchCodes.join(", ")
                          : "Org-wide"}
                      </Badge>
                      {!member.isActive && <Badge variant="destructive">Inactive</Badge>}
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
