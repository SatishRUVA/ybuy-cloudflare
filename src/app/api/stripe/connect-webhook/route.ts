import { NextResponse } from "next/server";
import { publicEnv } from "@/lib/env";
import { getPaymentsEnv } from "@/lib/env.server";
import { handleConnectEvent, verifyConnectEvent } from "@/lib/payments/connect";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/stripe/connect-webhook (Stripe Connect → us). Its own endpoint and signing secret
 * (STRIPE_CONNECT_WEBHOOK_SECRET), separate from the platform payments webhook. account.updated
 * upserts the owner's payout flags; a change in "can be paid out" pauses or resumes their
 * listings in the same DB transaction. Events are deduplicated through stripe_events.
 * 2xx stops Stripe retrying; 5xx makes it retry.
 */
export async function POST(request: Request) {
  const secret = getPaymentsEnv().stripeConnectWebhookSecret;
  const stripe = getStripe();
  const db = getSupabaseAdminClient();
  if (!secret || !stripe || !db) {
    console.error("[connect-webhook] not configured");
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const signature = request.headers.get("stripe-signature");
  const raw = await request.text();
  if (!signature) return NextResponse.json({ error: "missing_signature" }, { status: 400 });

  let event;
  try {
    event = await verifyConnectEvent(stripe, raw, signature, secret);
  } catch {
    console.warn("[connect-webhook] bad signature");
    return NextResponse.json({ error: "bad_signature" }, { status: 400 });
  }

  try {
    const result = await handleConnectEvent(event, {
      db,
      stripe,
      siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin,
    });
    console.info("[connect-webhook] applied", {
      eventId: event.id,
      type: event.type,
      account: event.account,
      ...result,
    });
    return NextResponse.json({ received: true, outcome: result.outcome });
  } catch (err) {
    console.error("[connect-webhook] failed", { eventId: event.id, type: event.type, err });
    return NextResponse.json({ error: "processing_failed" }, { status: 500 });
  }
}
