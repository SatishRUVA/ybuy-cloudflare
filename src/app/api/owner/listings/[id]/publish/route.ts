import { NextResponse } from "next/server";
import { OwnerListingError, publishListing } from "@/lib/api/owner-listings";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/owner/listings/[id]/publish → { status: published | pending_review, outcome }.
 * 401 · 404 · 409 connect_required · 422 incomplete (detail.missing) | value_too_high · 502 · 503
 */
export async function POST(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Publishing is temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to continue." }, 401);
  try {
    return json(await publishListing(db, id));
  } catch (err) {
    if (err instanceof OwnerListingError) return json(err.toBody(), err.status);
    console.error("[owner-listings] publish failed", { id, err });
    return json({ error: "failed", message: "We couldn't publish. Try again." }, 502);
  }
}
