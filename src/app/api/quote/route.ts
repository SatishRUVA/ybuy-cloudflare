import { NextResponse } from "next/server";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { QuoteRequestSchema } from "@/lib/quote/schema";
import { quoteListing } from "@/lib/quote/service";

const NO_STORE = { "cache-control": "no-store" };

/**
 * POST /api/quote  { listingId, startDate, endDate, quantity, handoff }
 * 200 quote · 400 invalid_request | invalid_dates | delivery_unavailable · 404 listing_not_found
 * 409 dates_unavailable | sold_out | insufficient_quantity · 502 quote_failed · 503 quote_unavailable
 */
export async function POST(request: Request) {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_request", message: "Send a JSON body." },
      { status: 400, headers: NO_STORE },
    );
  }
  const parsed = QuoteRequestSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid_request",
        message: "Check the dates, quantity and handoff.",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      { status: 400, headers: NO_STORE },
    );
  }

  const client = getSupabaseAnonClient();
  if (!client) {
    return NextResponse.json(
      { error: "quote_unavailable", message: "Pricing is temporarily unavailable." },
      { status: 503, headers: NO_STORE },
    );
  }

  try {
    const today = new Date().toISOString().slice(0, 10);
    const result = await quoteListing(client, parsed.data, today);
    if (!result.ok) {
      return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
    }
    return NextResponse.json(result.quote, { headers: NO_STORE });
  } catch (err) {
    console.error("[quote] failed", { listingId: parsed.data.listingId, err });
    return NextResponse.json(
      { error: "quote_failed", message: "We couldn't price this right now. Try again." },
      { status: 502, headers: NO_STORE },
    );
  }
}
