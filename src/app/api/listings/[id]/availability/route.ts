import { NextResponse } from "next/server";
import { z } from "zod";
import { collapseDays } from "@/lib/dates/range";
import { IsoDate } from "@/lib/quote/schema";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

const NO_STORE = { "cache-control": "no-store" };
const HORIZON_DAYS = 400;
const Query = z.object({ id: z.uuid(), qty: z.coerce.number().int().min(1).max(1000) });
const DaysSchema = z.array(IsoDate);

/**
 * GET /api/listings/:id/availability?qty=1
 * 200 { unavailableRanges: [{ startsOn, endsOn }] }: days (from yesterday, ~400 days) that can't
 * start or be inside a rental of `qty` units: owner-blocked, or fewer than `qty` units free after
 * confirmed bookings, active payment holds and auction reservations. Same rules as booking, which
 * still rechecks. 400 · 502 · 503
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = Query.safeParse({ id, qty: new URL(request.url).searchParams.get("qty") ?? "1" });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", message: "Check the listing and quantity." },
      { status: 400, headers: NO_STORE },
    );
  }
  const client = getSupabaseAnonClient();
  if (!client) {
    return NextResponse.json(
      { error: "availability_unavailable", message: "Availability is temporarily unavailable." },
      { status: 503, headers: NO_STORE },
    );
  }
  // One day of slack so a viewer west of UTC still sees their local today.
  const from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.now() + HORIZON_DAYS * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await client.rpc("listing_unavailable_days", {
    target: parsed.data.id,
    p_quantity: parsed.data.qty,
    p_from: from,
    p_to: to,
  });
  if (error) {
    console.error("[availability] failed", { listingId: parsed.data.id, message: error.message });
    return NextResponse.json(
      { error: "availability_failed", message: "We couldn't load availability. Try again." },
      { status: 502, headers: NO_STORE },
    );
  }
  return NextResponse.json(
    { unavailableRanges: collapseDays(DaysSchema.parse(data ?? [])) },
    { headers: NO_STORE },
  );
}
