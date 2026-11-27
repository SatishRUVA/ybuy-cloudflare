import { NextResponse } from "next/server";
import { z } from "zod";
import { IsoDate } from "@/lib/quote/schema";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

const NO_STORE = { "cache-control": "no-store" };
const Query = z.object({ id: z.uuid(), date: IsoDate });
const SlotsSchema = z.array(z.object({ start: z.string(), end: z.string(), full: z.boolean() }));

/**
 * GET /api/listings/:id/pickup-slots?date=YYYY-MM-DD (the listing's local date)
 * 200 { slots: [{ start, end, full }], configured, timezone } (UTC ISO times; `configured` is false
 * while the owner has set no pickup hours, so no window is needed; `timezone` is the listing's zone for
 * display) · 400 · 502 · 503
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = Query.safeParse({ id, date: new URL(request.url).searchParams.get("date") });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", message: "Check the listing and date." },
      { status: 400, headers: NO_STORE },
    );
  }
  const client = getSupabaseAnonClient();
  if (!client) {
    return NextResponse.json(
      { error: "slots_unavailable", message: "Pickup windows are temporarily unavailable." },
      { status: 503, headers: NO_STORE },
    );
  }
  const { data, error } = await client.rpc("pickup_slots", { target: parsed.data.id, p_date: parsed.data.date });
  if (error) {
    console.error("[pickup-slots] failed", { listingId: parsed.data.id, message: error.message });
    return NextResponse.json(
      { error: "slots_failed", message: "We couldn't load pickup windows. Try again." },
      { status: 502, headers: NO_STORE },
    );
  }
  const [hours, zone, fallback] = await Promise.all([
    client.from("listing_pickup_hours").select("id", { count: "exact", head: true }).eq("listing_id", parsed.data.id),
    client.from("listings").select("timezone").eq("id", parsed.data.id).maybeSingle(),
    client.from("platform_config").select("default_listing_timezone").maybeSingle(),
  ]);
  return NextResponse.json(
    {
      slots: SlotsSchema.parse(data),
      configured: (hours.count ?? 0) > 0,
      timezone: zone.data?.timezone ?? fallback.data?.default_listing_timezone ?? "UTC",
    },
    { headers: NO_STORE },
  );
}
