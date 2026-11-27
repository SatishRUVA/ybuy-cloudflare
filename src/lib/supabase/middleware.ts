import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { middlewareRedirect } from "@/lib/auth/origin";
import { onboardingUrl, safeNextPath, signInUrl } from "@/lib/auth/redirect";
import {
  isAuthPage,
  isProtectedPath,
  needsSessionCheck,
  requiresOnboarding,
} from "@/lib/auth/routes";
import { isSupabaseConfigured, publicEnv } from "@/lib/env";

/**
 * Session refresh + route protection. Edge-compatible (OpenNext on Workers doesn't run Node.js
 * middleware). Only protected routes and /sign-in pay for a session lookup; everything else passes
 * straight through to keep Worker CPU low.
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  let response = NextResponse.next({ request });
  if (!needsSessionCheck(pathname)) return response;

  // Dev-only mock session (NEXT_PUBLIC_DEV_MOCK_SESSION=1). Inlined so production builds compile
  // this branch away: NODE_ENV is "production" there. Proven by scripts/verify-dev-mock-guard.mjs.
  if (process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_DEV_MOCK_SESSION === "1") {
    return response;
  }

  const here = `${pathname}${search}`;
  if (!isSupabaseConfigured) {
    return isProtectedPath(pathname)
      ? middlewareRedirect(request, signInUrl(here, "auth_unavailable"), response)
      : response;
  }

  const supabase = createServerClient(
    publicEnv.NEXT_PUBLIC_SUPABASE_URL as string,
    publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet) => {
          for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet)
            response.cookies.set(name, value, options);
        },
      },
    },
  );

  // getUser() validates the JWT with Supabase (don't trust getSession() on the server).
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return isProtectedPath(pathname)
      ? middlewareRedirect(request, signInUrl(here), response)
      : response;
  }

  const onboardingPage = pathname === "/onboarding";
  if (isAuthPage(pathname) || requiresOnboarding(pathname) || onboardingPage) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("onboarding_completed_at")
      .eq("id", user.id)
      .maybeSingle();
    const onboarded = Boolean(profile?.onboarding_completed_at);
    const next = request.nextUrl.searchParams.get("next");

    if (isAuthPage(pathname)) {
      const dest = safeNextPath(next, "/");
      return middlewareRedirect(request, onboarded ? dest : onboardingUrl(dest), response);
    }
    if (onboardingPage && onboarded && !request.nextUrl.searchParams.has("email_verified")) {
      return middlewareRedirect(request, safeNextPath(next, "/"), response);
    }
    if (!onboarded && requiresOnboarding(pathname)) {
      return middlewareRedirect(request, onboardingUrl(here), response);
    }
  }
  return response;
}
