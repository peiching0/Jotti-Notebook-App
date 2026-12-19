/**
 * Route-guard decisions (pure), used by the Next.js middleware.
 *
 * Requirement 1.8: while a student is not authenticated, access to notebook
 * content is restricted and they are redirected to the sign-in form.
 */

/** Pages reachable without a session. */
export const PUBLIC_PATHS = [
  "/sign-in",
  "/register",
  "/forgot-password",
  "/reset-password",
  // Called by a scheduler, not a signed-in student. The route checks the
  // CRON_SECRET bearer token itself (R13.8).
  "/api/reminders/dispatch",
] as const;

/** Pages a signed-in student has no reason to see (sent to the home page). */
const GUEST_ONLY_PATHS = ["/sign-in", "/register"];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export type AuthDecision =
  | { type: "next" }
  | { type: "redirect"; to: string }
  | { type: "unauthorized" };

export function decideAuthAccess(input: {
  pathname: string;
  search?: string;
  isAuthenticated: boolean;
}): AuthDecision {
  const { pathname, search = "", isAuthenticated } = input;

  if (isAuthenticated) {
    if (GUEST_ONLY_PATHS.includes(pathname)) return { type: "redirect", to: "/" };
    return { type: "next" };
  }

  if (isPublicPath(pathname)) return { type: "next" };

  // API callers get a status code instead of an HTML redirect.
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return { type: "unauthorized" };
  }

  const target = `${pathname}${search}`;
  return {
    type: "redirect",
    to: target === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(target)}`,
  };
}

/**
 * Only same-site relative paths are accepted as post-sign-in destinations, so
 * a crafted `next` value cannot send a student to another origin.
 */
export function safeNextPath(raw: unknown, fallback = "/"): string {
  if (typeof raw !== "string") return fallback;
  if (raw.length === 0 || raw.length > 2048) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//")) return fallback;
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return fallback;
  const pathOnly = raw.split(/[?#]/)[0];
  if (isPublicPath(pathOnly)) return fallback;
  return raw;
}
