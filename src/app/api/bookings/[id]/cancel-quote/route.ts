import { NextResponse } from "next/server";
import { z } from "zod";
import { CancelQuoteSchema, mapCancelError } from "@/lib/payments/cancellations";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/bookings/:id/cancel-quote → what cancelling this paid booking now refunds, for the
 * renter or the owner (owners also get ownerFeeCents and cancellationsLeft). Read-only.
 * 200 quote · 401 · 404 booking_not_found · 409 not_cancellable | already_cancelled |
 * auction_not_cancellable · 502 · 503
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "booking_not_found", message: "We couldn't find that booking." }, 404);
  }
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to change this booking." }, 401);
  const { data, error } = await db.rpc("booking_cancel_quote", { target: id });
  if (error) {
    const mapped = mapCancelError(error);
    if (mapped) return json(mapped.body, mapped.status);
    console.error("[booking] cancel quote failed", { bookingId: id, error: error.message });
    return json({ error: "unavailable", message: "Try again shortly." }, 502);
  }
  return json(CancelQuoteSchema.parse(data));
}
