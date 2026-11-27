import { NextResponse } from "next/server";
import { z } from "zod";
import { PayAuctionRequestSchema } from "@/lib/auctions/schema";
import { quoteAuction } from "@/lib/auctions/service";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/auctions/:id/quote { protection?, installation? } → the winner's (or current
 * offeree's) price at the winning daily rate with those extras. Nothing is booked or charged.
 * 200 { quote | null, extrasLocked } · 400 · 401 · 403 no_offer · 404 · 409 offer_expired |
 * already_paid · 422 · 502 · 503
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
  const parsed = PayAuctionRequestSchema.safeParse(body);
  if (!parsed.success) {
    return json({ error: "invalid_request", message: "Check your payment options." }, 400);
  }

  const reader = await getSupabaseServerClient();
  const db = getSupabaseAdminClient();
  if (!reader || !db) {
    return json({ error: "payments_unavailable", message: "Payment is temporarily unavailable." }, 503);
  }
  const {
    data: { user },
  } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to pay." }, 401);

  try {
    const result = await quoteAuction(reader, db, user.id, id, parsed.data, {
      today: new Date().toISOString().slice(0, 10),
    });
    if (!result.ok) return json(result.body, result.status);
    return json(result.value);
  } catch (err) {
    console.error("[auction-quote] failed", { auctionId: id, err });
    return json({ error: "quote_failed", message: "We couldn't price this. Try again." }, 502);
  }
}
