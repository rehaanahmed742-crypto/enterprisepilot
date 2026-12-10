import Link from "next/link";
import { ArrowLeft, LogOut, ShieldBan } from "lucide-react";
import { signOutAction } from "@/app/actions/auth";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ROLE_LABELS, type UserRole } from "@/types/database";

export function WorkspaceAccessDenied({
  userEmail,
  reason,
  fullHeight = true,
}: {
  userEmail: string;
  reason: "no_membership" | "inactive_membership" | "no_assigned_branches";
  // Standalone pages (app layout, auth layout is already full-height) need the
  // full-screen wrapper; embedded inside AppShell the shell's own <main> owns
  // height/padding, so nested min-h-screen would double-size the card.
  fullHeight?: boolean;
}) {
  const explanation =
    reason === "inactive_membership"
      ? "Your organization membership is currently deactivated. Contact your organization administrator to restore access."
      : reason === "no_assigned_branches"
        ? "Your branch-scoped role does not currently have any active assigned branches. Contact your organization administrator."
        : "Your account does not hold an active organization membership. Self-service workspace enrollment is disabled.";

  return (
    <div
      className={
        fullHeight
          ? "flex min-h-screen items-center justify-center bg-background p-4"
          : "flex items-center justify-center p-4"
      }
    >
      <Card className="w-full max-w-md border-destructive/30">
        <CardHeader className="space-y-2">
          <div className="flex items-center gap-2 text-destructive">
            <ShieldBan className="size-5 shrink-0" aria-hidden="true" />
            <CardTitle>Workspace Access Denied</CardTitle>
          </div>
          <CardDescription>
            Authenticated as{" "}
            <span className="font-medium text-foreground">
              {userEmail || "signed-in account"}
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm leading-relaxed text-muted-foreground">{explanation}</p>
        </CardContent>
        <CardFooter className="flex items-center justify-between gap-3">
          <Badge variant="outline">403 · Membership Required</Badge>
          <form action={signOutAction}>
            <Button type="submit" variant="outline" size="sm">
              <LogOut className="size-3.5" aria-hidden="true" />
              <span>Sign out</span>
            </Button>
          </form>
        </CardFooter>
      </Card>
    </div>
  );
}

export function RouteAccessDenied({
  routeLabel,
  role,
  requiredSummary,
}: {
  routeLabel: string;
  role: UserRole;
  requiredSummary: string;
}) {
  return (
    <div className="space-y-6">
      <Card className="border-destructive/30">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-destructive">
              <ShieldBan className="size-5 shrink-0" aria-hidden="true" />
              <CardTitle>Access Denied — {routeLabel}</CardTitle>
            </div>
            <Badge variant="outline">{ROLE_LABELS[role]}</Badge>
          </div>
          <CardDescription>
            Server authorization denied access to this module for your current role.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">{requiredSummary}</p>
        </CardContent>
        <CardFooter>
          <Link
            href="/"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
            <span>Return to Overview</span>
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
