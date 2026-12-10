import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { WorkspaceAccessDenied } from "@/components/auth/access-denied-card";
import { AppShell } from "@/components/shell/app-shell";
import { getCachedWorkspaceAuthState } from "@/lib/auth/context";

export const dynamic = "force-dynamic";

export default async function ProtectedAppLayout({ children }: { children: ReactNode }) {
  const authState = await getCachedWorkspaceAuthState();

  if (authState.status === "setup_required") {
    redirect("/login?reason=setup_required");
  }

  if (authState.status === "unauthenticated") {
    redirect(authState.hadAuthCookies ? "/login?reason=session_expired" : "/login");
  }

  if (authState.status === "access_denied") {
    return (
      <WorkspaceAccessDenied userEmail={authState.user.email} reason={authState.reason} />
    );
  }

  return <AppShell context={authState.context}>{children}</AppShell>;
}
