import { json, readBody, withSession } from "@/lib/handoff/route";
import { LEG_ACTIONS, runAction } from "@/lib/handoff/service";

type Ctx = { params: Promise<{ id: string; leg: string; action: string }> };

/**
 * POST /api/bookings/:id/legs/:leg/:action: on-my-way | arrived | pin | verify | fallback |
 * no-show | reschedule. `pin` returns the 6-digit PIN to the receiver only. `verify` returns
 * { ok, error?, attemptsLeft? }; a wrong PIN is 200 with ok: false so the attempt is counted.
 * 200 · 401 · 403 · 404 · 409 · 422 code · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id, leg, action } = await params;
  const def = Object.hasOwn(LEG_ACTIONS, action) ? LEG_ACTIONS[action] : undefined;
  if (!def) return json({ error: "not_found", message: "Unknown action." }, 404);
  return withSession([id, leg], async (db) => runAction(db, def, leg, await readBody(request)), action);
}
