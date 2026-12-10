// Shared by the sign-in server action and its unit test. Kept out of
// src/app/actions/auth.ts because a "use server" file may only export
// async functions.
export const GENERIC_SIGN_IN_ERROR =
  "Invalid email or password, or account is unavailable.";

type SignInAuthError = { code?: string; status?: number; name?: string };

/**
 * Maps a Supabase signInWithPassword error to a user-safe message.
 * Credential failures keep the exact generic message so wrong-password and
 * unknown-email stay indistinguishable (anti-enumeration). Only states
 * Supabase reveals after a correct password (unconfirmed/banned) or
 * infrastructure states get their own message. Never surface error.message:
 * it can leak provider/project detail and varies across GoTrue versions.
 */
export function signInErrorMessage(error: SignInAuthError): string {
  switch (error.code) {
    case "email_not_confirmed":
      return "This account's email has not been confirmed. Contact your administrator.";
    case "user_banned":
      return "This account is unavailable. Contact your administrator.";
    case "over_request_rate_limit":
    case "too_many_requests":
      return "Too many sign-in attempts. Wait a moment and try again.";
    case "invalid_credentials":
      return GENERIC_SIGN_IN_ERROR;
    default:
      break;
  }
  if (error.status === 429 || error.name === "AuthRetryableFetchError") {
    return "Too many sign-in attempts. Wait a moment and try again.";
  }
  if (error.status === 400 || error.status === 401 || error.status === 403) {
    return GENERIC_SIGN_IN_ERROR;
  }
  // Server log carries name/code/status only — never the email or password.
  console.error("[auth:signIn]", error.name, error.code, error.status);
  return "Sign-in is unavailable right now. Please try again later.";
}
