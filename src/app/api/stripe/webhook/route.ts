import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import { getPaymentsEnv } from "@/lib/env.server";
import { handleStripeEvent, verifyStripeEvent } from "@/lib/payments/events";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/stripe/webhook (Stripe → us). Verifies the signature on the raw body, then applies
 * the event idempotently. checkout.session.completed confirms; checkout.session.expired and
 * async_payment_failed release the dates; a late payment is refunded. 2xx tells Stripe to stop
 * retrying; 5xx makes it retry (the event isn't recorded when processing fails).
 */
export async function POST(request: Request) {
  const secret = getPaymentsEnv().stripeWebhookSecret;
  const stripe = getStripe();
  const db = getSupabaseAdminClient();
  if (!secret || !stripe || !db) {
    console.error("[webhook] not configured");
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const signature = request.headers.get("stripe-signature");
  const raw = await request.text();
  if (!signature) return NextResponse.json({ error: "missing_signature" }, { status: 400 });

  let event;
  try {
    event = await verifyStripeEvent(stripe, raw, signature, secret);
  } catch {
    console.warn("[webhook] bad signature");
    return NextResponse.json({ error: "bad_signature" }, { status: 400 });
  }

  try {
    const result = await handleStripeEvent(event, {
      db,
      stripe,
      siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin,
    });
    console.info("[webhook] applied", {
      eventId: event.id,
      type: event.type,
      outcome: result.outcome,
      bookingId: result.bookingId,
    });
    return NextResponse.json({ received: true, outcome: result.outcome });
  } catch (err) {
    console.error("[webhook] failed", { eventId: event.id, type: event.type, err });
    return NextResponse.json({ error: "processing_failed" }, { status: 500 });
  }
}
