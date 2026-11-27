import { json, withSession } from "@/lib/handoff/route";
import { HandoffError } from "@/lib/handoff/service";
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
