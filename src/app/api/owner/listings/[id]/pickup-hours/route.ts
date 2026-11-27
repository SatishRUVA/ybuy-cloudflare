import { readBody, withSession } from "@/lib/handoff/route";
import { HandoffError, PickupHoursSchema, savePickupHours } from "@/lib/handoff/service";

type Ctx = { params: Promise<{ id: string }> };

/**
 * PUT /api/owner/listings/:id/pickup-hours { timezone, hours: [{ weekday, open, close, capacity }],
 * expectedUpdatedAt? } → { updatedAt, timezone, hours }. Replaces the weekly pickup hours.
 * 200 · 401 · 404 · 409 stale · 422 invalid_hours | invalid_timezone · 502 · 503
 */
export async function PUT(request: Request, { params }: Ctx) {
  const { id } = await params;
  return withSession(
    [id],
    async (db) => {
      const parsed = PickupHoursSchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_hours");
      return savePickupHours(db, id, parsed.data);
    },
    "pickup-hours",
  );
}
