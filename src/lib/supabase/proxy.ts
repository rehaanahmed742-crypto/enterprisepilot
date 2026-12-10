import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { isPublicRoutePath, sanitizeRedirectPath } from "@/lib/validation/redirect";
import type { Database } from "@/types/database";

function hasSupabaseAuthCookies(request: NextRequest): boolean {
  return request.cookies.getAll().some((cookie) => cookie.name.startsWith("sb-"));
}

function buildLoginRedirectUrl(
  request: NextRequest,
  reason?: "setup_required" | "session_expired",
): URL {
  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = "";

  const targetPath = sanitizeRedirectPath(
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
  );
  if (targetPath !== "/") {
    loginUrl.searchParams.set("next", targetPath);
  }
  if (reason) {
    loginUrl.searchParams.set("reason", reason);
  }
  return loginUrl;
}

export async function handleProxySession(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  if (pathname === "/api/health" || pathname.startsWith("/api/cron/")) {
    return NextResponse.next({ request });
  }

  const config = getPublicSupabaseConfig();

  if (!config.configured) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "UNAUTHENTICATED",
            message: "Authentication service is not configured.",
          },
        },
        {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    if (isPublicRoutePath(pathname) || request.headers.has("next-action")) {
      return NextResponse.next({ request });
    }

    return NextResponse.redirect(buildLoginRedirectUrl(request, "setup_required"));
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient<Database>(config.url, config.anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        for (const [key, value] of Object.entries(headers)) {
          response.headers.set(key, value);
        }
      },
    },
  });

  // Verify and refresh JWT session tokens via @supabase/ssr getClaims() before route execution.
  const { data, error } = await supabase.auth.getClaims();
  const hasValidClaims = !error && Boolean(data?.claims?.sub);

  if (!hasValidClaims) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "UNAUTHENTICATED",
            message: "Authentication required.",
          },
        },
        {
          status: 401,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }

    if (isPublicRoutePath(pathname) || request.headers.has("next-action")) {
      return response;
    }

    const hadCookies = hasSupabaseAuthCookies(request);
    const redirectResponse = NextResponse.redirect(
      buildLoginRedirectUrl(request, hadCookies ? "session_expired" : undefined),
    );
    for (const cookie of response.cookies.getAll()) {
      redirectResponse.cookies.set(cookie);
    }
    redirectResponse.headers.set("Cache-Control", "no-store");
    return redirectResponse;
  }

  // Prevent intermediate caching of authenticated responses.
  response.headers.set(
    "Cache-Control",
    "private, no-cache, no-store, must-revalidate, max-age=0",
  );
  return response;
}
