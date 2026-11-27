import { NextResponse } from "next/server";
import { z } from "zod";
import { PlaceBidRequestSchema } from "@/lib/auctions/schema";
import { placeBid } from "@/lib/auctions/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/auctions/:id/bids { amountCents } → places a daily-rate bid. Never charges anything.
 * Runs with the bidder's session; every rule is enforced by public.place_bid.
 * 201 AuctionState & { bid } · 400 · 401 · 403 not_eligible | own_auction · 404
 * 409 not_started | ended | max_bids | too_low (minBidCents) · 422 below_floor | above_cap · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "auction_not_found", message: "We couldn't find this auction." }, 404);
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_request", message: "Send a JSON body." }, 400);
  }
  const parsed = PlaceBidRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: "invalid_request", message: "Enter a whole-cent daily rate." }, 400);
  }

  const client = await getSupabaseServerClient();
  if (!client) {
    return json({ error: "auctions_unavailable", message: "Bidding is temporarily unavailable." }, 503);
  }
  const {
    data: { user },
  } = await client.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to bid." }, 401);

  try {
    const result = await placeBid(client, id, parsed.data.amountCents);
    if (!result.ok) {
      console.info("[bid] rejected", { auctionId: id, bidderId: user.id, error: result.body.error });
      return json(result.body, result.status);
    }
    console.info("[bid] placed", {
      auctionId: id,
      bidderId: user.id,
      amountCents: parsed.data.amountCents,
      endsAt: result.value.endsAt,
    });
    return json(result.value, 201);
  } catch (err) {
    console.error("[bid] failed", { auctionId: id, err });
    return json({ error: "bid_failed", message: "We couldn't place your bid. Try again." }, 502);
  }
}
