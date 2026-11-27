import { NextResponse } from "next/server";
import { z } from "zod";
import { LIVE_AUCTIONS_MAX_IDS } from "@/lib/auctions/schema";
import { getListingAuctions } from "@/lib/auctions/service";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

const Ids = z.array(z.uuid()).min(1).max(LIVE_AUCTIONS_MAX_IDS);

/**
 * GET /api/auctions/live?listings=<id>,<id> → { serverNow, auctions[] }: current bid and end time
 * for the homepage and search cards. Public data only (cookie-less anon client), briefly cached
 * so polling cards cost one cheap RPC per edge cache window.
 * 200 · 400 invalid_request · 502 · 503
 */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("listings") ?? "";
  const parsed = Ids.safeParse([...new Set(raw.split(",").filter(Boolean))]);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request", message: `Send 1 to ${LIVE_AUCTIONS_MAX_IDS} listing ids.` },
      { status: 400 },
    );
  }
  const client = getSupabaseAnonClient();
  if (!client) {
    return NextResponse.json(
      { error: "auctions_unavailable", message: "Auctions are temporarily unavailable." },
      { status: 503 },
    );
  }
  try {
    const body = await getListingAuctions(client, parsed.data);
    return NextResponse.json(body, {
      headers: { "cache-control": "public, max-age=0, s-maxage=10, stale-while-revalidate=20" },
    });
  } catch (err) {
    console.error("[auction] live summaries failed", { count: parsed.data.length, err });
    return NextResponse.json(
      { error: "auction_failed", message: "We couldn't load live bids." },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }
}
