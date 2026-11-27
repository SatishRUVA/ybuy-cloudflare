import { NextResponse, type NextRequest } from "next/server";

/**
 * Same-origin redirect with a *relative* Location header, for Route Handlers. Browsers resolve it
 * against the URL they actually requested, so it stays correct when the server sees an internal
 * host (seen with `next start`). Session cookies therefore stay on the right origin.
 * `path` must already be a safe, root-relative path (see safeNextPath / signInUrl).
 */
export function relativeRedirect(path: string, from?: NextResponse): NextResponse {
  const res = new NextResponse(null, { status: 307, headers: { Location: path } });
  if (from) for (const cookie of from.cookies.getAll()) res.cookies.set(cookie);
  return res;
}

/**
 * Absolute redirect for middleware. OpenNext's router requires an absolute Location from
 * middleware, so build it from the request URL (correct in production; `wrangler dev` reports
 * `localhost` because of its local proxy). Carries refreshed auth cookies from `from`.
 */
export function middlewareRedirect(
  request: NextRequest,
  path: string,
  from: NextResponse,
): NextResponse {
  const res = NextResponse.redirect(new URL(path, request.url));
  for (const cookie of from.cookies.getAll()) res.cookies.set(cookie);
  return res;
}
