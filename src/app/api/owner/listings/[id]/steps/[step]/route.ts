import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { OwnerListingError, STEP_SAVERS } from "@/lib/api/owner-listings";
import { SAVE_STEPS, StepInputSchemas, type SaveStepId } from "@/lib/api/schemas/owner-listing";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

/**
 * POST /api/owner/listings/[id]/steps/[step] saves one wizard step through its RPC as the caller.
 * 200 { updatedAt, … } · 400 invalid_request · 401 · 404 · 409 stale|locked_*|connect_required
 * 422 any other RPC code (message + detail) · 502 failed · 503 unavailable
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ id: string; step: string }> },
) {
  const { id, step } = await ctx.params;
  if (!(SAVE_STEPS as readonly string[]).includes(step)) {
    return json({ error: "invalid_request", message: "Unknown step." }, 404);
  }
  const key = step as SaveStepId;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_request", message: "Send a JSON body." }, 400);
  }
  const parsed = StepInputSchemas[key].safeParse(body);
  if (!parsed.success) {
    return json({ error: "invalid_request", message: "Check the highlighted fields." }, 400);
  }
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Saving is temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to continue." }, 401);

  try {
    const save = STEP_SAVERS[key] as (
      db: SupabaseClient,
      id: string,
      input: unknown,
    ) => Promise<Record<string, unknown>>;
    const result = await save(db, id, parsed.data);
    // Photos the owner didn't keep: remove from Storage (the RPC returns the stray objects).
    if (key === "photos" && Array.isArray(result.orphans) && result.orphans.length > 0) {
      await db.storage.from("listing-photos").remove(result.orphans as string[]);
    }
    return json(result);
  } catch (err) {
    if (err instanceof OwnerListingError) return json(err.toBody(), err.status);
    console.error("[owner-listings] step failed", { step, id, err });
    return json({ error: "failed", message: "We couldn't save that. Try again." }, 502);
  }
}
