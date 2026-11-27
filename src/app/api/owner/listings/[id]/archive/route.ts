import { NextResponse } from "next/server";
import { archiveListing, OwnerListingError } from "@/lib/api/owner-listings";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/owner/listings/[id]/archive → { status: "archived" }.
 * 401 · 404 · 422 has_upcoming_bookings | auction_open · 502 · 503
 */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Archiving is temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to continue." }, 401);
  try {
    return json(await archiveListing(db, id));
  } catch (err) {
    if (err instanceof OwnerListingError) return json(err.toBody(), err.status);
    console.error("[owner-listings] archive failed", { id, err });
    return json({ error: "failed", message: "We couldn't archive that. Try again." }, 502);
  }
}
