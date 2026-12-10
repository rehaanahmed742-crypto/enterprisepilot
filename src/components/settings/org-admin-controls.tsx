"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { manageMembershipAction, upsertBranchAction } from "@/app/actions/settings";
import { StatusMessage } from "@/components/shell/status-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { ROLE_LABELS, USER_ROLES, type UserRole } from "@/types/database";

export interface SettingsBranchItem {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
}

export interface SettingsMembershipItem {
  id: string;
  userId: string;
  role: UserRole;
  isActive: boolean;
  email: string;
  fullName: string;
  branchIds: string[];
  branchCodes: string[];
}

export function OrgAdminSettingsControls({
  branches,
  memberships,
}: {
  branches: SettingsBranchItem[];
  memberships: SettingsMembershipItem[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = React.useTransition();

  // Branch form state
  const [editBranchId, setEditBranchId] = React.useState<string>("");
  const [branchCode, setBranchCode] = React.useState("");
  const [branchName, setBranchName] = React.useState("");
  const [branchActive, setBranchActive] = React.useState(true);
  const [branchFeedback, setBranchFeedback] = React.useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  // Membership form state
  const [selectedUserId, setSelectedUserId] = React.useState(
    memberships[0]?.userId ?? "",
  );
  const selectedMember = memberships.find((m) => m.userId === selectedUserId);
  const [memberRole, setMemberRole] = React.useState<UserRole>(
    selectedMember?.role ?? "sales_staff",
  );
  const [memberActive, setMemberActive] = React.useState<boolean>(
    selectedMember?.isActive ?? true,
  );
  const [memberBranchIds, setMemberBranchIds] = React.useState<string[]>(
    selectedMember?.branchIds ?? [],
  );
  const [memberFeedback, setMemberFeedback] = React.useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  function selectBranchToEdit(branchId: string) {
    setEditBranchId(branchId);
    setBranchFeedback(null);
    if (!branchId) {
      setBranchCode("");
      setBranchName("");
      setBranchActive(true);
      return;
    }
    const found = branches.find((b) => b.id === branchId);
    if (found) {
      setBranchCode(found.code);
      setBranchName(found.name);
      setBranchActive(found.isActive);
    }
  }

  function selectMemberToEdit(userId: string) {
    setSelectedUserId(userId);
    setMemberFeedback(null);
    const found = memberships.find((m) => m.userId === userId);
    if (found) {
      setMemberRole(found.role);
      setMemberActive(found.isActive);
      setMemberBranchIds(found.branchIds);
    }
  }

  function toggleBranchAssignment(branchId: string) {
    setMemberBranchIds((prev) =>
      prev.includes(branchId)
        ? prev.filter((id) => id !== branchId)
        : [...prev, branchId],
    );
  }

  function handleBranchSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBranchFeedback(null);
    startTransition(async () => {
      const res = await upsertBranchAction({
        branchId: editBranchId || null,
        code: branchCode,
        name: branchName,
        isActive: branchActive,
      });
      if (!res.ok) {
        setBranchFeedback({
          type: "error",
          text: `${res.error.code}: ${res.error.message}`,
        });
        return;
      }
      setBranchFeedback({
        type: "ok",
        text: `Saved branch ${res.data.code} (${res.data.name}).`,
      });
      if (!editBranchId) {
        setBranchCode("");
        setBranchName("");
      }
      router.refresh();
    });
  }

  const requiresBranches =
    memberRole === "branch_manager" || memberRole === "sales_staff";

  function handleMembershipSubmit(e: React.FormEvent) {
    e.preventDefault();
    setMemberFeedback(null);
    startTransition(async () => {
      const res = await manageMembershipAction({
        targetUserId: selectedUserId,
        role: memberRole,
        branchIds: requiresBranches ? memberBranchIds : [],
        isActive: memberActive,
      });
      if (!res.ok) {
        setMemberFeedback({
          type: "error",
          text: `${res.error.code}: ${res.error.message}`,
        });
        return;
      }
      setMemberFeedback({
        type: "ok",
        text: `Updated membership (${ROLE_LABELS[res.data.role]}, ${res.data.isActive ? "active" : "inactive"}).`,
      });
      router.refresh();
    });
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="min-w-0">
        <CardHeader className="border-b border-rule">
          <CardTitle>Manage Branch</CardTitle>
          <CardDescription>Create or update an organization branch</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleBranchSubmit} className="space-y-4 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="branch-edit-target">Target</Label>
              <Select
                id="branch-edit-target"
                value={editBranchId}
                onChange={(e) => selectBranchToEdit(e.target.value)}
                disabled={isPending}
              >
                <option value="">Create new branch</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    Edit {b.code} · {b.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="branch-code-input">Branch code</Label>
                <Input
                  id="branch-code-input"
                  value={branchCode}
                  onChange={(e) => setBranchCode(e.target.value)}
                  placeholder="BR-MIA"
                  required
                  disabled={isPending}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="branch-name-input">Branch name</Label>
                <Input
                  id="branch-name-input"
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="Miami Storefront"
                  required
                  disabled={isPending}
                />
              </div>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
              <input
                type="checkbox"
                checked={branchActive}
                onChange={(e) => setBranchActive(e.target.checked)}
                disabled={isPending}
                className="size-4 rounded border-input accent-brand"
              />
              <span>Branch is active</span>
            </label>
            {branchFeedback && (
              <StatusMessage
                tone={branchFeedback.type === "error" ? "error" : "success"}
                message={branchFeedback.text}
              />
            )}
            <div>
              <Button type="submit" size="sm" disabled={isPending}>
                {isPending ? "Saving…" : editBranchId ? "Update branch" : "Create branch"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card className="min-w-0">
        <CardHeader className="border-b border-rule">
          <CardTitle>Manage Membership</CardTitle>
          <CardDescription>
            Update role, branch assignments, and active state (last active admin
            protected)
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleMembershipSubmit} className="space-y-4 text-sm">
            <div className="space-y-1.5">
              <Label htmlFor="member-select">Member</Label>
              <Select
                id="member-select"
                value={selectedUserId}
                onChange={(e) => selectMemberToEdit(e.target.value)}
                disabled={isPending}
              >
                {memberships.map((m) => (
                  <option key={m.userId} value={m.userId}>
                    {m.fullName} ({m.email})
                  </option>
                ))}
              </Select>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="member-role-select">Role</Label>
                <Select
                  id="member-role-select"
                  value={memberRole}
                  onChange={(e) => setMemberRole(e.target.value as UserRole)}
                  disabled={isPending}
                >
                  {USER_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex items-end sm:pb-2">
                <label className="inline-flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
                  <input
                    type="checkbox"
                    checked={memberActive}
                    onChange={(e) => setMemberActive(e.target.checked)}
                    disabled={isPending}
                    className="size-4 rounded border-input accent-brand"
                  />
                  <span>Active membership</span>
                </label>
              </div>
            </div>

            {requiresBranches ? (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted-foreground">
                  Assigned active branches
                </p>
                <div className="flex flex-wrap gap-2">
                  {branches
                    .filter((b) => b.isActive)
                    .map((b) => {
                      const checked = memberBranchIds.includes(b.id);
                      return (
                        <label
                          key={b.id}
                          className={cn(
                            "inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors",
                            checked
                              ? "border-info-border bg-info-bg text-info"
                              : "border-border bg-raised text-foreground hover:bg-muted/70",
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleBranchAssignment(b.id)}
                            disabled={isPending}
                            className="size-4 rounded border-input accent-brand"
                          />
                          <span className="font-mono">{b.code}</span>
                        </label>
                      );
                    })}
                </div>
              </div>
            ) : (
              <div>
                <Badge variant="outline">Org-wide role (all branches)</Badge>
              </div>
            )}

            {memberFeedback && (
              <StatusMessage
                tone={memberFeedback.type === "error" ? "error" : "success"}
                message={memberFeedback.text}
              />
            )}

            <div>
              <Button type="submit" size="sm" disabled={isPending || !selectedUserId}>
                {isPending ? "Updating…" : "Update membership"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
