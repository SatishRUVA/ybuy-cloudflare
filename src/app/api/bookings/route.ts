import { NextResponse } from "next/server";
import { CreateBookingRequestSchema } from "@/lib/booking/schema";
import { createBooking } from "@/lib/booking/service";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/bookings → creates a pending_payment booking that holds dates, units and delivery
 * windows for platform_config.booking_hold_minutes. Prices come from the server quote engine.
 * 201 { booking, quote } · 400 validation · 401 signed out · 403 own_listing · 404 listing
 * 409 dates_unavailable | insufficient_quantity | outside_delivery_area | slot_full
 * 502 booking_failed · 503 booking_unavailable
 */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_request", message: "Send a JSON body." }, 400);
  }
  const parsed = CreateBookingRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      {
        error: "invalid_request",
        message: "Check your booking details.",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      400,
    );
  }

  const reader = await getSupabaseServerClient();
  const writer = getSupabaseAdminClient();
  if (!reader || !writer) {
    return json(
      { error: "booking_unavailable", message: "Booking is temporarily unavailable." },
      503,
    );
  }
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to book." }, 401);

  try {
    const today = new Date().toISOString().slice(0, 10);
    const result = await createBooking(reader, writer, user.id, parsed.data, today);
    if (!result.ok) {
      console.info("[booking] rejected", {
        listingId: parsed.data.listingId,
        renterId: user.id,
        error: result.body.error,
      });
      return json(result.body, result.status);
    }
    console.info("[booking] created", {
      bookingId: result.value.booking.id,
      listingId: parsed.data.listingId,
      renterId: user.id,
      totalCents: result.value.quote.total.amountCents,
    });
    return json(result.value, 201);
  } catch (err) {
    console.error("[booking] failed", { listingId: parsed.data.listingId, err });
    return json({ error: "booking_failed", message: "We couldn't book this. Try again." }, 502);
  }
}
