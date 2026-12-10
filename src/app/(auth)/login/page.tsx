import { redirect } from "next/navigation";
import { WorkspaceAccessDenied } from "@/components/auth/access-denied-card";
import { LoginForm } from "@/components/auth/login-form";
import { getCachedWorkspaceAuthState } from "@/lib/auth/context";
import { sanitizeRedirectPath } from "@/lib/validation/redirect";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; reason?: string }>;
}) {
  const params = await searchParams;
  const safeNext = sanitizeRedirectPath(params.next);
  const authState = await getCachedWorkspaceAuthState();

  if (authState.status === "authorized") {
    redirect(safeNext);
  }

  if (authState.status === "access_denied") {
    return (
      <WorkspaceAccessDenied
        userEmail={authState.user.email}
        reason={authState.reason}
        fullHeight={false}
      />
    );
  }

  return (
    <LoginForm
      nextPath={safeNext}
      setupRequired={authState.status === "setup_required"}
      missingKeys={authState.status === "setup_required" ? authState.missingKeys : []}
      privilegedKeyRejected={
        authState.status === "setup_required"
          ? Boolean(authState.privilegedKeyRejected)
          : false
      }
      reason={
        params.reason ??
        (authState.status === "unauthenticated" && authState.hadAuthCookies
          ? "session_expired"
          : undefined)
      }
    />
  );
}
