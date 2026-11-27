import { NextResponse } from "next/server";
import { signInUrl } from "@/lib/auth/redirect";
import { publicEnv } from "@/lib/env";
import { getPayoutAccount, syncAccountFromStripe } from "@/lib/payments/connect";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const BECOME = "/owner/become";

/**
 * GET /owner/connect/return (Stripe sends the owner back here). Reads the account from Stripe,
 * applies it (webhooks may arrive later), then redirects to /owner/become?connect=
 * complete | pending | error. Stripe's return doesn't mean onboarding finished.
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
  if (!user) return to(signInUrl("/owner/connect/return"));

  try {
    const account = await getPayoutAccount(db, user.id);
    if (!account) return to(BECOME);
    const result = await syncAccountFromStripe(
      { db, stripe, siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? origin },
      account.accountId,
    );
    const done =
      result.outcome === "updated" ? result.payoutsEnabled : account.detailsSubmitted && account.payoutsEnabled;
    console.info("[connect] return", { ownerId: user.id, outcome: result.outcome, payoutsEnabled: done });
    return to(`${BECOME}?connect=${done ? "complete" : "pending"}`);
  } catch (err) {
    console.error("[connect] return failed", { ownerId: user.id, err });
    return to(`${BECOME}?connect=error`);
  }
}
