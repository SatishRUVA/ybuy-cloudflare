import { NextResponse } from "next/server";
import { z } from "zod";
import { publicEnv } from "@/lib/env";
import { getPaymentsEnv } from "@/lib/env.server";
import { BALANCE_ERROR_MESSAGE, BalanceError, startBalanceCheckout } from "@/lib/payments/balances";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/payments/balances/:id/checkout → Stripe Checkout URL (cards only) for one open
 * balance. No body: the amount comes from the database. The webhook marks it paid.
 * 200 { url } · 401 · 404 balance_not_found · 409 balance_settled/in_progress/already_paid · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "balance_not_found", message: BALANCE_ERROR_MESSAGE.balance_not_found }, 404);
  }
  const reader = await getSupabaseServerClient();
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!reader || !db || !stripe) {
    return json({ error: "payments_unavailable", message: "Payment is temporarily unavailable." }, 503);
  }
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to pay." }, 401);
  try {
    const result = await startBalanceCheckout({ db, stripe }, id, user.id, {
      siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin,
      paymentMethodConfig: getPaymentsEnv().stripePaymentMethodConfig,
    });
    console.info("[balances] checkout", { balanceId: id, renterId: user.id });
    return json(result);
  } catch (err) {
    if (err instanceof BalanceError) return json(err.toBody(), err.status);
    console.error("[balances] checkout failed", { balanceId: id, err });
    return json({ error: "checkout_failed", message: "We couldn't open payment. Try again." }, 502);
  }
}
