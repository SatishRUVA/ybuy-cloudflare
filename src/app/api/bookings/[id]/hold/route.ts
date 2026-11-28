import { publicEnv } from "@/lib/env";
import { json, withSession } from "@/lib/handoff/route";
import { HandoffError } from "@/lib/handoff/service";
import { startBankConfirmation } from "@/lib/payments/charges";
import { holdAction } from "@/lib/payments/holds";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/bookings/:id/hold → the renter's security hold { status, bookingStatus, amountCents,
 * actionDeadline, clientSecret }. clientSecret is set only while the bank wants the renter to
 * confirm (Stripe.js on /bookings/[id]/hold). 200 · 401 · 404 · 502 · 503
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  const admin = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!admin || !stripe) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  return withSession(
    [id],
    async (_db, userId) => {
      const hold = await holdAction({ db: admin, stripe }, id, userId);
      if (!hold) throw new HandoffError("booking_not_found");
      return hold;
    },
    "hold",
  );
}

/**
 * POST /api/bookings/:id/hold → starts the bank confirmation for a hold in requires_action:
 * { done } or { redirectUrl } (Stripe-hosted; back to /bookings/:id/confirm/hold).
 * 200 · 401 · 404 · 422 not_allowed · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  const admin = getSupabaseAdminClient();
  const stripe = getStripe();
  if (!admin || !stripe) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  return withSession(
    [id],
    async (_db, userId) => {
      const { data, error } = await admin.rpc("hold_action_context", { target: id, renter: userId });
      if (error) throw new Error(error.message);
      const ctx = data as { paymentIntentId: string | null } | null;
      if (!ctx) throw new HandoffError("booking_not_found");
      if (!ctx.paymentIntentId) throw new HandoffError("not_allowed");
      const origin = publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin;
      return startBankConfirmation(stripe, ctx.paymentIntentId, `${origin}/bookings/${id}/confirm/hold?returned=1`);
    },
    "hold-confirm",
  );
}
