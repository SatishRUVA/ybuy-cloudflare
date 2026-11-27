import { json, readBody, withSession } from "@/lib/handoff/route";
import { BOOKING_ACTIONS, runAction } from "@/lib/handoff/service";

type Ctx = { params: Promise<{ id: string; action: string }> };

/**
 * POST /api/bookings/:id/handoff/:action: windows | condition | respond-condition |
 * installation | complete-review | damage | overdue | early-return | respond-reschedule.
 * The database checks the caller's role, the booking state and the time.
 * 200 state · 401 · 403 · 404 · 409 · 422 code · 502 · 503
 */
export async function POST(request: Request, { params }: Ctx) {
  const { id, action } = await params;
  const def = Object.hasOwn(BOOKING_ACTIONS, action) ? BOOKING_ACTIONS[action] : undefined;
  if (!def) return json({ error: "not_found", message: "Unknown action." }, 404);
  return withSession([id], async (db) => runAction(db, def, id, await readBody(request)), action);
}
