import { NextResponse } from "next/server";
import { z } from "zod";
import { fetchDeliverySlots } from "@/lib/booking/service";
import { IsoDate } from "@/lib/quote/schema";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

const NO_STORE = { "cache-control": "no-store" };
const Query = z.object({ id: z.uuid(), start: IsoDate, end: IsoDate });

/**
 * GET /api/listings/:id/delivery-slots?start=YYYY-MM-DD&end=YYYY-MM-DD
 * Owner-defined delivery windows on the pickup (drop-off) and return (return pickup) dates.
 * 200 { slots: [{ id, date, windowStart, windowEnd, full }] } · 400 · 502 · 503
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const url = new URL(request.url);
  const parsed = Query.safeParse({
    id,
    start: url.searchParams.get("start"),
    end: url.searchParams.get("end"),
  });
  if (!parsed.success || parsed.data.end < parsed.data.start) {
    return NextResponse.json(
      { error: "invalid_request", message: "Check the listing and dates." },
      { status: 400, headers: NO_STORE },
    );
  }
  const client = getSupabaseAnonClient();
  if (!client) {
    return NextResponse.json(
      { error: "slots_unavailable", message: "Delivery windows are temporarily unavailable." },
      { status: 503, headers: NO_STORE },
    );
  }
  try {
    const slots = await fetchDeliverySlots(
      client,
      parsed.data.id,
      parsed.data.start,
      parsed.data.end,
    );
    return NextResponse.json({ slots }, { headers: NO_STORE });
  } catch (err) {
    console.error("[delivery-slots] failed", { listingId: parsed.data.id, err });
    return NextResponse.json(
      { error: "slots_failed", message: "We couldn't load delivery windows. Try again." },
      { status: 502, headers: NO_STORE },
    );
  }
}
