import type { EmailOtpType } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";
import { fromSupabaseError } from "@/lib/auth/errors";
import { postSignInRedirect } from "@/lib/auth/post-sign-in";
import { relativeRedirect } from "@/lib/auth/origin";
import { safeNextPath, signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const OTP_TYPES: EmailOtpType[] = ["email", "magiclink", "signup", "email_change"];

/**
 * Email link landing (magic link sign-in and email-change confirmation). The email template links
 * here with `token_hash` + `type` (docs/auth-setup.md#email-templates), which works even when the
 * link is opened in a different browser than the one that requested it.
 */
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const next = searchParams.get("next");
  // Cookies set via next/headers during this handler are attached to the returned response.
  const to = (path: string) => relativeRedirect(path);

  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  if (!tokenHash || !type || !OTP_TYPES.includes(type))
    return to(signInUrl(next ?? "/", "link_invalid"));

  const supabase = await getSupabaseServerClient();
  if (!supabase) return to(signInUrl(next ?? "/", "auth_unavailable"));

  const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
  if (error || !data.user) {
    const code = error ? fromSupabaseError(error) : "link_invalid";
    const shown =
      code === "link_expired" || code === "rate_limited" || code === "auth_unavailable"
        ? code
        : "link_invalid";
    // An email change is confirmed from inside onboarding/account: send them back there.
    if (type === "email_change") return to(`/onboarding?email_error=${shown}`);
    return to(signInUrl(next ?? "/", shown));
  }

  if (type === "email_change") {
    const dest = new URL(safeNextPath(next, "/onboarding"), "http://x");
    dest.searchParams.set("email_verified", "1");
    return to(`${dest.pathname}${dest.search}`);
  }
  return to(await postSignInRedirect(supabase, data.user, next));
}
