/**
 * Route access rules, enforced in src/middleware.ts. Real data protection is row-level security
 * in Postgres; this only decides where to send people.
 */
const PROTECTED_PREFIXES = [
  "/onboarding",
  "/activity",
  "/owner",
  "/account",
  "/messages",
  "/notifications",
  "/bookings",
  "/book",
  "/requests",
] as const;

function matches(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** Requires a signed-in user. */
export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => matches(pathname, p));
}

/** Signed-in users must finish onboarding before using these. */
export function requiresOnboarding(pathname: string): boolean {
  return isProtectedPath(pathname) && !matches(pathname, "/onboarding");
}

/** Pages a signed-in user should be bounced away from. */
export function isAuthPage(pathname: string): boolean {
  return pathname === "/sign-in";
}

/** Whether the middleware needs to look at the session at all (keeps other requests cheap). */
export function needsSessionCheck(pathname: string): boolean {
  return isProtectedPath(pathname) || isAuthPage(pathname);
}
