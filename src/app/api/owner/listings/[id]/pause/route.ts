import { NextResponse } from "next/server";
import { z } from "zod";
import { OwnerListingError, setListingPaused } from "@/lib/api/owner-listings";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

const Body = z.object({ paused: z.boolean() });

/**
 * POST /api/owner/listings/[id]/pause { paused } → { status: paused | published }.
 * 400 · 401 · 404 · 409 connect_required (resume) · 422 not_published · 502 · 503
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request", message: "Send { paused }." }, 400);
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Pausing is temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to continue." }, 401);
  try {
    return json(await setListingPaused(db, id, parsed.data.paused));
  } catch (err) {
    if (err instanceof OwnerListingError) return json(err.toBody(), err.status);
    console.error("[owner-listings] pause failed", { id, err });
    return json({ error: "failed", message: "We couldn't update that. Try again." }, 502);
  }
}
