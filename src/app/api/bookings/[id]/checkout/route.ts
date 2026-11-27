import { NextResponse } from "next/server";
import { z } from "zod";
import { publicEnv } from "@/lib/env";
import { getPaymentsEnv } from "@/lib/env.server";
import { startCheckout } from "@/lib/payments/checkout";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/bookings/:id/checkout → Stripe Checkout URL for the renter's pending booking.
 * No body: amounts come from the booking's server-side quote snapshot. Reuses an open session.
 * 200 { url, sessionId, expiresAt, reused } · 401 · 404 booking_not_found
 * 409 already_confirmed | hold_expired | hold_ending · 502 checkout_failed · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "booking_not_found", message: "We couldn't find this booking." }, 404);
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
    const result = await startCheckout(db, stripe, user.id, id, {
      siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin,
      nowMs: Date.now(),
      paymentMethodConfig: getPaymentsEnv().stripePaymentMethodConfig,
    });
    if (!result.ok) {
      console.info("[checkout] rejected", { bookingId: id, renterId: user.id, error: result.body.error });
      return json(result.body, result.status);
    }
    console.info("[checkout] session", {
      bookingId: id,
      renterId: user.id,
      sessionId: result.value.sessionId,
      reused: result.value.reused,
    });
    return json(result.value);
  } catch (err) {
    console.error("[checkout] failed", { bookingId: id, err });
    return json({ error: "checkout_failed", message: "We couldn't open payment. Try again." }, 502);
  }
}
