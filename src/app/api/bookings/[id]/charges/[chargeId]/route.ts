import { publicEnv } from "@/lib/env";
import { json, withSession } from "@/lib/handoff/route";
import { HandoffError } from "@/lib/handoff/service";
import { chargeAction, startBankConfirmation } from "@/lib/payments/charges";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

type Ctx = { params: Promise<{ id: string; chargeId: string }> };

function deps() {
  const db = getSupabaseAdminClient();
  const stripe = getStripe();
  return db && stripe ? { db, stripe } : null;
}

/**
 * GET /api/bookings/:id/charges/:chargeId → the renter's late-fee or damage charge on the card
 * { kind, status, amountCents } (server amounts). Renter only. 200 · 401 · 404 · 502 · 503
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { id, chargeId } = await params;
  const d = deps();
  if (!d) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  return withSession(
    [id, chargeId],
    async (_db, userId) => {
      const c = await chargeAction(d, id, chargeId, userId);
      if (!c) throw new HandoffError("booking_not_found");
      return { kind: c.kind, status: c.status, amountCents: c.amountCents, needsAction: c.clientSecret !== null };
    },
    "charge",
  );
}

/**
 * POST /api/bookings/:id/charges/:chargeId → starts the bank confirmation for a charge in
 * requires_action: { done } or { redirectUrl } (Stripe-hosted). 200 · 401 · 404 · 409 · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id, chargeId } = await params;
  const d = deps();
  if (!d) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  return withSession(
    [id, chargeId],
    async (_db, userId) => {
      const { data, error } = await d.db.rpc("charge_action_context", { target: id, p_charge: chargeId, renter: userId });
      if (error) throw new Error(error.message);
      const ctx = data as { paymentIntentId: string | null } | null;
      if (!ctx) throw new HandoffError("booking_not_found");
      if (!ctx.paymentIntentId) throw new HandoffError("not_allowed");
      const origin = publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin;
      return startBankConfirmation(d.stripe, ctx.paymentIntentId, `${origin}/bookings/${id}/confirm/fee?charge=${chargeId}&returned=1`);
    },
    "charge-confirm",
  );
}
