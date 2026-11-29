import { NextResponse } from "next/server";
import { OwnerListingError, saveBidding } from "@/lib/api/owner-listings";
import { BiddingInputSchema } from "@/lib/api/schemas/owner-listing";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/owner/listings/[id]/bidding { enabled, startDate, endDate, quantity, minBidCents }
 * Opens or stops bidding on a live listing. 400 · 401 · 404 · 409 stale | locked_auction ·
 * 422 not_published | window_too_short | too_soon | invalid_dates | min_bid_out_of_range … · 502 · 503
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = BiddingInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request", message: "Check the bidding details." }, 400);
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Bidding is temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to continue." }, 401);
  try {
    return json(await saveBidding(db, id, parsed.data));
  } catch (err) {
    if (err instanceof OwnerListingError) return json(err.toBody(), err.status);
    console.error("[owner-listings] bidding failed", { id, err });
    return json({ error: "failed", message: "We couldn't save bidding. Try again." }, 502);
  }
}
