import type { NextRequest } from "next/server";
import { fromOAuthRedirect, fromSupabaseError } from "@/lib/auth/errors";
import { postSignInRedirect } from "@/lib/auth/post-sign-in";
import { relativeRedirect } from "@/lib/auth/origin";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

/**
 * OAuth (PKCE) return point: Google/Facebook → Supabase → here with `?code=` or `?error=`.
 * Exchanges the code for a session cookie, applies the account-linking guard, then routes to
 * onboarding or the original destination.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const next = searchParams.get("next");
  // Cookies set via next/headers during this handler are attached to the returned response.
  const to = (path: string) => relativeRedirect(path);

  const oauthError = searchParams.get("error");
  if (oauthError) {
    return to(
      signInUrl(next ?? "/", fromOAuthRedirect(oauthError, searchParams.get("error_description"))),
    );
  }

  const code = searchParams.get("code");
  if (!code) return to(signInUrl(next ?? "/", "oauth_failed"));

  const supabase = await getSupabaseServerClient();
  if (!supabase) return to(signInUrl(next ?? "/", "auth_unavailable"));

  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) {
    const mapped = error ? fromSupabaseError(error) : "session_failed";
    return to(signInUrl(next ?? "/", mapped === "unknown" ? "session_failed" : mapped));
  }

  return to(await postSignInRedirect(supabase, data.user, next));
}
