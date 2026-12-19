import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { decideAuthAccess } from "@/lib/auth/routes";

/**
 * Refreshes the Supabase session cookie on every request and guards routes.
 * Requirement 1.8: unauthenticated visitors cannot reach notebook content and
 * are redirected to the sign-in form.
 */
export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  let isAuthenticated = false;
  if (url && anonKey) {
    const supabase = createServerClient(url, anonKey, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(
          cookiesToSet: {
            name: string;
            value: string;
            options?: Record<string, unknown>;
          }[]
        ) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    });

    try {
      // getUser() validates the token with Supabase; getSession() would only
      // read the cookie and must not be trusted for authorization.
      const { data } = await supabase.auth.getUser();
      isAuthenticated = Boolean(data.user);
    } catch {
      isAuthenticated = false;
    }
  }

  const { pathname, search } = request.nextUrl;
  const decision = decideAuthAccess({ pathname, search, isAuthenticated });

  if (decision.type === "unauthorized") {
    return NextResponse.json({ error: "Not authenticated." }, { status: 401 });
  }

  if (decision.type === "redirect") {
    const redirect = NextResponse.redirect(new URL(decision.to, request.url));
    // Carry over any refreshed session cookies.
    response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie));
    return redirect;
  }

  return response;
}

export const config = {
  matcher: [
    // Everything except Next internals and static assets.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
