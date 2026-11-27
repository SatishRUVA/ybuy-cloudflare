import { NextResponse } from "next/server";
import { deleteDraft, OwnerListingError } from "@/lib/api/owner-listings";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

/**
 * DELETE /api/owner/listings/[id] removes a draft and its photos → { deleted: true }.
 * 401 · 404 · 422 not_draft · 502 · 503
 */
export async function DELETE(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Deleting is temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to continue." }, 401);
  try {
    const { objects } = await deleteDraft(db, id);
    if (objects.length > 0) {
      // The row is gone; a failed cleanup must not fail the delete.
      const { error } = await db.storage.from("listing-photos").remove(objects);
      if (error) console.error("[owner-listings] photo cleanup failed", { id, message: error.message });
    }
    return json({ deleted: true });
  } catch (err) {
    if (err instanceof OwnerListingError) return json(err.toBody(), err.status);
    console.error("[owner-listings] delete failed", { id, err });
    return json({ error: "failed", message: "We couldn't delete that. Try again." }, 502);
  }
}
