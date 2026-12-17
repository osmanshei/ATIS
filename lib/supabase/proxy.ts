import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { APP_SESSION_COOKIE, isAppSessionValid } from "@/lib/session";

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

  // getClaims verifies the Supabase JWT. The signed ATIS cookie is bound to
  // its session_id, so a client cannot forge or reuse a timestamp for another
  // Supabase session to extend the six-hour absolute limit.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  const userIsAuthenticated = Boolean(claims?.sub);
  const sessionId =
    typeof claims?.session_id === "string" ? claims.session_id : null;
  const hasValidAppSession = isAppSessionValid(
    request.cookies.get(APP_SESSION_COOKIE)?.value,
    sessionId,
  );

  if (userIsAuthenticated && !hasValidAppSession) {
    await supabase.auth.signOut();
    response.cookies.delete(APP_SESSION_COOKIE);
  } else if (!userIsAuthenticated) {
    response.cookies.delete(APP_SESSION_COOKIE);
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
