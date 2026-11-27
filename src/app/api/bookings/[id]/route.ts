import { NextResponse } from "next/server";
import { z } from "zod";
import { BookingPaymentStatusSchema } from "@/lib/payments/schema";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/bookings/:id → the renter's booking and payment status (polled by the success and
 * cancel pages). Only the webhook or reconciliation ever confirms a booking.
 * 200 BookingPaymentStatus · 401 · 404 · 503
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  const notFound = () =>
    json({ error: "booking_not_found", message: "We couldn't find this booking." }, 404);
  if (!z.uuid().safeParse(id).success) return notFound();
  const reader = await getSupabaseServerClient();
  if (!reader) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to see this booking." }, 401);

  const { data, error } = await reader.rpc("get_booking_payment_status", { target: id });
  if (error) {
    console.error("[booking] status failed", { bookingId: id, error: error.message });
    return json({ error: "unavailable", message: "Try again shortly." }, 502);
  }
  if (!data) return notFound();
  return json(BookingPaymentStatusSchema.parse(data));
}
