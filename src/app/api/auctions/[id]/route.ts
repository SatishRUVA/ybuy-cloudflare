import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuctionState } from "@/lib/auctions/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/auctions/:id → public auction state. Bidders appear as "Bidder n"; `viewer` is set
 * for signed-in users. The database closes a due auction (and advances a lapsed offer) on read.
 * 200 AuctionState · 404 auction_not_found · 502 · 503
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "auction_not_found", message: "We couldn't find this auction." }, 404);
  }
  const reader = await getSupabaseServerClient();
  if (!reader) {
    return json({ error: "auctions_unavailable", message: "Auctions are temporarily unavailable." }, 503);
  }
  try {
    const state = await getAuctionState(reader, id);
    if (!state) {
      return json({ error: "auction_not_found", message: "We couldn't find this auction." }, 404);
    }
    return json(state);
  } catch (err) {
    console.error("[auction] state failed", { auctionId: id, err });
    return json({ error: "auction_failed", message: "We couldn't load this auction. Try again." }, 502);
  }
}
