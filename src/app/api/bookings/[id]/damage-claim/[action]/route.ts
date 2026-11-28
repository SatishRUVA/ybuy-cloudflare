import { json, readBody, withSession } from "@/lib/handoff/route";
import { CLAIM_ACTIONS, runAction } from "@/lib/handoff/service";

type Ctx = { params: Promise<{ id: string; action: string }> };

/**
 * POST /api/bookings/:id/damage-claim/:action: respond (renter: accept | dispute) | withdraw
 * (owner, while open) | evidence (owner: uploaded claim-evidence path or comparable link) |
 * note (renter, during manual review). 200 handoff state · 401 · 404 · 409 · 422 · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id, action } = await params;
  const def = action !== "file" && Object.hasOwn(CLAIM_ACTIONS, action) ? CLAIM_ACTIONS[action] : undefined;
  if (!def) return json({ error: "not_found", message: "Unknown action." }, 404);
  return withSession([id], async (db) => runAction(db, def, id, await readBody(request)), `damage-claim:${action}`);
}
