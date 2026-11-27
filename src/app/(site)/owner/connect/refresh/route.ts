import { NextResponse } from "next/server";
import { signInUrl } from "@/lib/auth/redirect";
import { publicEnv } from "@/lib/env";
import { createOnboardingLink, getPayoutAccount } from "@/lib/payments/connect";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const BECOME = "/owner/become";

/**
 * GET /owner/connect/refresh (Stripe sends the owner here when an onboarding link expired or
 * was reused). Creates a fresh link and redirects to it; without an account, back to /owner/become.
 */
export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  const to = (path: string) => NextResponse.redirect(new URL(path, origin), 303);
  const reader = await getSupabaseServerClient();
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!reader || !db || !stripe) return to(`${BECOME}?connect=error`);
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return to(signInUrl("/owner/connect/refresh"));

  try {
    const account = await getPayoutAccount(db, user.id);
    if (!account) return to(BECOME);
    const url = await createOnboardingLink(
      { stripe, siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? origin },
      account.accountId,
    );
    return NextResponse.redirect(url, 303);
  } catch (err) {
    console.error("[connect] refresh failed", { ownerId: user.id, err });
    return to(`${BECOME}?connect=error`);
  }
}
