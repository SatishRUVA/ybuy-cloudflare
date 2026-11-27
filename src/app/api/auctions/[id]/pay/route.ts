import { NextResponse } from "next/server";
import { z } from "zod";
import { PayAuctionRequestSchema } from "@/lib/auctions/schema";
import { payAuction } from "@/lib/auctions/service";
import { publicEnv } from "@/lib/env";
import { getPaymentsEnv } from "@/lib/env.server";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/auctions/:id/pay → Stripe Checkout URL for the winner's (or current offeree's)
 * pending booking at the winning daily rate. Optional body { handoff, protection, installation,
 * delivery } prices extras normally. The session lasts 30 minutes from now and the offer's hold
 * extends to its end (never past the pickup cutoff minus the configured margin).
 * 200 { url, sessionId, expiresAt, reused } · 400 · 401 · 403 no_offer · 404
 * 409 offer_expired | already_paid | extras_locked | hold_ending · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "auction_not_found", message: "We couldn't find this auction." }, 404);
  }
  let body: unknown = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "invalid_request", message: "Send a JSON body." }, 400);
    }
  }
  const parsed = PayAuctionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: "invalid_request", message: "Check your payment options." }, 400);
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
    const nowMs = Date.now();
    const result = await payAuction(reader, db, stripe, user.id, id, parsed.data, {
      siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin,
      nowMs,
      today: new Date(nowMs).toISOString().slice(0, 10),
      paymentMethodConfig: getPaymentsEnv().stripePaymentMethodConfig,
    });
    if (!result.ok) {
      console.info("[auction-pay] rejected", { auctionId: id, renterId: user.id, error: result.body.error });
      return json(result.body, result.status);
    }
    console.info("[auction-pay] session", {
      auctionId: id,
      renterId: user.id,
      sessionId: result.value.sessionId,
      reused: result.value.reused,
    });
    return json(result.value);
  } catch (err) {
    console.error("[auction-pay] failed", { auctionId: id, err });
    return json({ error: "checkout_failed", message: "We couldn't open payment. Try again." }, 502);
  }
}
