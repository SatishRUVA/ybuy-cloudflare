import { NextResponse } from "next/server";
import { getPayoutAccount } from "@/lib/payments/connect";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/owner/connect/dashboard-link → { url } of a one-time Stripe Express dashboard login
 * for the caller's payout account. 401 · 409 not_onboarded · 502 connect_failed · 503
 */
export async function POST() {
  const reader = await getSupabaseServerClient();
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!reader || !db || !stripe) {
    return json({ error: "connect_unavailable", message: "Payouts are temporarily unavailable." }, 503);
  }
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to see your payouts." }, 401);
  try {
    const account = await getPayoutAccount(db, user.id);
    if (!account || !account.detailsSubmitted) {
      return json({ error: "not_onboarded", message: "Finish payout setup first." }, 409);
    }
    const link = await stripe.accounts.createLoginLink(account.accountId);
    return json({ url: link.url });
  } catch (err) {
    console.error("[connect] dashboard link failed", { ownerId: user.id, err });
    return json({ error: "connect_failed", message: "We couldn't open your Stripe dashboard. Try again." }, 502);
  }
}
