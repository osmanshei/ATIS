import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  APP_SESSION_COOKIE,
  APP_SESSION_DURATION_SECONDS,
  isAppSessionValid,
  refreshAppSessionToken,
} from "@/lib/session";

const PUBLIC_PATHS = ["/login", "/auth"];

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  const pathname = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some(
    (path) => pathname === path || pathname.startsWith(`${path}/`),
  );

  // The signed ATIS cookie enforces both a 30-minute idle timeout and a
  // six-hour absolute limit, independently of browser cookie persistence.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  const userIsAuthenticated = Boolean(claims?.sub);
  const sessionId =
    typeof claims?.session_id === "string" ? claims.session_id : null;
  const sessionCookie = request.cookies.get(APP_SESSION_COOKIE)?.value;
  const hasValidAppSession = isAppSessionValid(sessionCookie, sessionId);

  if (userIsAuthenticated && !hasValidAppSession) {
    await supabase.auth.signOut();
    response.cookies.delete(APP_SESSION_COOKIE);
  } else if (!userIsAuthenticated) {
    response.cookies.delete(APP_SESSION_COOKIE);
  } else if (sessionId) {
    // Every authenticated application request refreshes the signed activity
    // timestamp, while preserving the original issue time (six-hour maximum).
    const refreshedToken = refreshAppSessionToken(sessionCookie, sessionId);
    if (refreshedToken) {
      response.cookies.set(APP_SESSION_COOKIE, refreshedToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: APP_SESSION_DURATION_SECONDS,
      });
    }
  }

  const isProtectedPath = !isPublic && pathname !== "/";

  if (isProtectedPath && (!userIsAuthenticated || !hasValidAppSession)) {
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    url.search = "";

    if (userIsAuthenticated) {
      url.searchParams.set(
        "message",
        "Your session has expired. Please sign in again.",
      );
    } else {
      url.searchParams.set("next", pathname);
    }

    const redirectResponse = NextResponse.redirect(url);
    response.cookies.getAll().forEach(({ name, value, ...options }) => {
      redirectResponse.cookies.set(name, value, options);
    });
    redirectResponse.cookies.delete(APP_SESSION_COOKIE);
    return redirectResponse;
  }

  if (userIsAuthenticated && pathname === "/login" && hasValidAppSession) {
    const url = request.nextUrl.clone();
    url.pathname = "/dashboard";
    url.search = "";
    return NextResponse.redirect(url);
  }

  return response;
}
