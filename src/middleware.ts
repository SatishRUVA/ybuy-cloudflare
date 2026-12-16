import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

/**
 * Preview only: the staff app prototypes, open to anyone, at /support (Support agent),
 * /supervisor (Support supervisor) and /admin (Admin). They hold sample data only and save
 * nothing to YBuy. Everything under /admin/* keeps working as before.
 */
const PROTOTYPES: Record<string, string> = {
  "/support": "/prototypes/agent.html",
  "/supervisor": "/prototypes/supervisor.html",
  "/admin": "/prototypes/admin.html",
};

export function middleware(request: NextRequest) {
  const prototype = PROTOTYPES[request.nextUrl.pathname.replace(/\/$/, "") || "/"];
  if (prototype) return NextResponse.rewrite(new URL(prototype, request.url));
  return updateSession(request);
}

export const config = {
  // Node.js runtime on Vercel (the Supabase SSR client needs Node APIs). Skip static assets and images.
  runtime: "nodejs",
  matcher: [
    "/((?!_next/static|_next/image|images/|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|woff2)$).*)",
  ],
};
