import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import { createOnboardingLink, getPayoutAccount } from "@/lib/payments/connect";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/owner/connect/link → { url } of a one-time Stripe onboarding page for the caller's
 * account. 401 signed out · 409 no_account (call /api/owner/connect/account first) ·
 * 502 connect_failed · 503 connect_unavailable
 */
export async function POST(request: Request) {
  const reader = await getSupabaseServerClient();
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!reader || !db || !stripe) {
    return json({ error: "connect_unavailable", message: "Payout setup is temporarily unavailable." }, 503);
  }
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to set up payouts." }, 401);

  try {
    const account = await getPayoutAccount(db, user.id);
    if (!account) return json({ error: "no_account", message: "Start payout setup first." }, 409);
    const siteUrl = publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin;
    const url = await createOnboardingLink({ stripe, siteUrl }, account.accountId);
    console.info("[connect] link", { ownerId: user.id, accountId: account.accountId });
    return json({ url });
  } catch (err) {
    console.error("[connect] link failed", { ownerId: user.id, err });
    return json({ error: "connect_failed", message: "We couldn't open payout setup. Try again." }, 502);
  }
}
