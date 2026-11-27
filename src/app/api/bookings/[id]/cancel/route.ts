import { NextResponse } from "next/server";
import { z } from "zod";
import { publicEnv } from "@/lib/env";
import { cancelPaid } from "@/lib/payments/cancel-route";
import { expireCheckoutSession } from "@/lib/payments/events";
import { CheckoutContextSchema } from "@/lib/payments/schema";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/bookings/:id/cancel
 * - No body: the renter cancels their unpaid booking (releases the hold) and its open Checkout
 *   Session is expired at Stripe. If the session can't be expired now, reconciliation retries; a
 *   payment that still lands is refunded automatically.
 * - { expectedTier, reason? } (Phase 9b): the renter cancels a paid booking under the
 *   cancellation policy (see GET cancel-quote); the refund is sent right away.
 * 200 { status: "cancelled", ... } · 400 · 401 · 404 · 409 not_cancellable | already_cancelled |
 * auction_not_cancellable | tier_changed
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "not_cancellable", message: "This booking can't be changed any more." }, 409);
  }
  const reader = await getSupabaseServerClient();
  if (!reader) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to change this booking." }, 401);

  const body: unknown = await request.json().catch(() => null);
  if (body && typeof body === "object" && "expectedTier" in body) {
    return cancelPaid(request, reader, id, body, { reasonRequired: false });
  }

  // RLS-bound: renters can cancel only their own unpaid, unexpired booking.
  const { data: cancelled, error } = await reader.rpc("cancel_booking", { target: id });
  if (error) {
    console.error("[booking] cancel failed", { bookingId: id, error: error.message });
    return json({ error: "unavailable", message: "Try again shortly." }, 502);
  }
  if (cancelled !== true) {
    return json({ error: "not_cancellable", message: "This booking can't be changed any more." }, 409);
  }
  console.info("[booking] cancelled", { bookingId: id, renterId: user.id });

  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  if (db && stripe) {
    try {
      const ctx = await db.rpc("checkout_context", { target: id, renter: user.id });
      const open = ctx.error ? null : CheckoutContextSchema.parse(ctx.data).openSession;
      if (open) {
        await expireCheckoutSession(
          { db, stripe, siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin },
          open.id,
          id,
        );
      }
    } catch (err) {
      console.error("[booking] session expiry deferred to reconciliation", { bookingId: id, err });
    }
  }
  return json({ status: "cancelled" });
}
