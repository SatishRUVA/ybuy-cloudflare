import { readBody, withSession } from "@/lib/handoff/route";
import { CLAIM_ACTIONS, runAction } from "@/lib/handoff/service";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/bookings/:id/damage-claim { amountCents, description, photos, lossKind? } — the owner
 * files a damage claim during the review window. The database checks the cap (declared item
 * value, or deductible + coverage when protected), the minimum, the window and the photos.
 * 200 handoff state · 401 · 404 · 409 claim_exists · 422 code · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  return withSession([id], async (db) => runAction(db, CLAIM_ACTIONS.file!, id, await readBody(request)), "damage-claim");
}
