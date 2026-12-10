const FALLBACK_ORIGIN = "http://127.0.0.1";

const PLACEHOLDER_PATH_PREFIXES = ["/login", "/auth/"];

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Validates a requested post-login redirect target and coerces any unsafe,
 * external, protocol-relative, backslash, or auth-loop target back to "/".
 */
export function sanitizeRedirectPath(rawNext: string | null | undefined): string {
  if (!rawNext || typeof rawNext !== "string") {
    return "/";
  }

  const trimmed = rawNext.trim();
  if (trimmed.length === 0 || trimmed.length > 2048) {
    return "/";
  }

  if (
    /[\x00-\x1f\x7f]/.test(trimmed) ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\") ||
    trimmed.includes("\\")
  ) {
    return "/";
  }

  const decodedPrefix = safeDecode(trimmed);
  if (
    decodedPrefix.startsWith("//") ||
    decodedPrefix.startsWith("/\\") ||
    decodedPrefix.includes("\\")
  ) {
    return "/";
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, FALLBACK_ORIGIN);
  } catch {
    return "/";
  }

  if (parsed.origin !== FALLBACK_ORIGIN || !parsed.pathname.startsWith("/")) {
    return "/";
  }

  const decodedPathname = safeDecode(parsed.pathname);
  if (
    parsed.pathname.startsWith("//") ||
    decodedPathname.startsWith("//") ||
    decodedPathname.includes("\\")
  ) {
    return "/";
  }

  if (
    PLACEHOLDER_PATH_PREFIXES.some(
      (prefix) =>
        parsed.pathname === prefix ||
        parsed.pathname.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`),
    )
  ) {
    return "/";
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function isPublicRoutePath(pathname: string): boolean {
  if (pathname === "/login" || pathname.startsWith("/login/")) {
    return true;
  }
  if (pathname === "/api/health" || pathname.startsWith("/auth/")) {
    return true;
  }
  return false;
}
