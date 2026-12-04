/**
 * Return-URL handling. Only same-origin, root-relative paths are allowed, so `?next=` can never
 * send someone to another site (open-redirect protection).
 */
const BASE = "http://ybuy.invalid";

export function safeNextPath(input: string | null | undefined, fallback = "/"): string {
  if (!input) return fallback;
  const value = input.trim();
  // Must be root-relative, and not protocol-relative ("//evil") or backslash tricks ("/\evil").
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  // Reject control characters (incl. encoded newlines that some browsers normalise).
  if (/[\u0000-\u001f\u007f]/.test(value)) return fallback;
  try {
    if (/[\u0000-\u001f\u007f]/.test(decodeURIComponent(value))) return fallback;
  } catch {
    return fallback; // malformed percent-encoding
  }
  let url: URL;
  try {
    url = new URL(value, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE) return fallback;
  // Never bounce back into either auth flow.
  if (
    url.pathname.startsWith("/auth/") ||
    url.pathname === "/sign-in" ||
    url.pathname === "/admin/sign-in" ||
    url.pathname === "/control/sign-in"
  ) {
    return fallback;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `/sign-in?next=…` for the given path (and optional error code). */
export function signInUrl(nextPath: string, error?: string): string {
  const params = new URLSearchParams();
  const next = safeNextPath(nextPath, "");
  if (next && next !== "/") params.set("next", next);
  if (error) params.set("error", error);
  const qs = params.toString();
  return qs ? `/sign-in?${qs}` : "/sign-in";
}

/** Staff sign-in for the requested portal, with a safe `next` (never loops back into sign-in). */
export function staffSignInUrl(nextPath: string): string {
  const next = safeNextPath(nextPath, "/admin");
  const signIn = next === "/control" || next.startsWith("/control/")
    ? "/control/sign-in"
    : "/admin/sign-in";
  return `${signIn}?next=${encodeURIComponent(next)}`;
}

export function onboardingUrl(nextPath: string): string {
  const next = safeNextPath(nextPath, "");
  return next && next !== "/" && !next.startsWith("/onboarding")
    ? `/onboarding?next=${encodeURIComponent(next)}`
    : "/onboarding";
}
