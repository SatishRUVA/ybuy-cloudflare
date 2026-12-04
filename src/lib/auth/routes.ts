/**
 * Route access rules, enforced in src/middleware.ts. Real data protection is row-level security
 * in Postgres; this only decides where to send people. Staff portals are protected but skip
 * customer onboarding: staff access comes from staff_members, profiles do not grant it.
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

const STAFF_PREFIXES = ["/admin", "/control"] as const;
const STAFF_AUTH_PAGES = ["/admin/sign-in", "/control/sign-in"] as const;

function matches(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function matchesAny(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((p) => matches(pathname, p));
}

/** Requires a signed-in user. */
export function isProtectedPath(pathname: string): boolean {
  return (
    !isStaffAuthPage(pathname) &&
    (matchesAny(pathname, PROTECTED_PREFIXES) || matchesAny(pathname, STAFF_PREFIXES))
  );
}

/** True for either staff portal (including its sign-in page). */
export function isStaffPath(pathname: string): boolean {
  return matchesAny(pathname, STAFF_PREFIXES);
}

/** The staff sign-in page is public but still gets a session check. */
export function isStaffAuthPage(pathname: string): boolean {
  return matchesAny(pathname, STAFF_AUTH_PAGES);
}

/** Signed-in users must finish onboarding before using customer account areas. */
export function requiresOnboarding(pathname: string): boolean {
  return (
    matchesAny(pathname, PROTECTED_PREFIXES) &&
    !matches(pathname, "/onboarding") &&
    !isStaffPath(pathname)
  );
}

/** Customer pages a signed-in user should be bounced away from. */
export function isAuthPage(pathname: string): boolean {
  return pathname === "/sign-in";
}

/** Whether the middleware needs to look at the session at all (keeps other requests cheap). */
export function needsSessionCheck(pathname: string): boolean {
  return isProtectedPath(pathname) || isAuthPage(pathname) || isStaffAuthPage(pathname);
}
