import { cancelJson, cancelPaid, isUuid } from "@/lib/payments/cancel-route";
import { getSupabaseServerClient } from "@/lib/supabase/server";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/owner/bookings/:id/cancel { expectedTier: "owner", reason } → the owner cancels a
 * paid booking: the renter gets everything back, the owner fee is taken from future payouts and
 * the cancellation counts toward the limit.
 * 200 { status, tier, refundCents, ownerFeeCents, listingsPaused } · 400 reason_required ·
 * 401 · 404 · 409 not_cancellable | already_cancelled | tier_changed · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!isUuid(id)) return cancelJson({ error: "booking_not_found", message: "We couldn't find that booking." }, 404);
  const reader = await getSupabaseServerClient();
  if (!reader) return cancelJson({ error: "unavailable", message: "Try again shortly." }, 503);
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return cancelJson({ error: "unauthorized", message: "Sign in to change this booking." }, 401);
  const body = await request.json().catch(() => null);
  return cancelPaid(request, reader, id, body, { reasonRequired: true });
}
