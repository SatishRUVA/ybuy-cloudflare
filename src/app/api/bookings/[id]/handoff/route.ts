import { withSession } from "@/lib/handoff/route";
import { getHandoffState } from "@/lib/handoff/service";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/bookings/:id/handoff → the viewer's handoff state: status, role, legs (windows, PIN
 * state, arrivals), hold status and the actions allowed now, plus the photo limits from
 * platform_config and the server clock for countdowns. Renter or owner only.
 * 200 · 401 · 404 · 502 · 503
 */
export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  return withSession(
    [id],
    async (db) => {
      const state = (await getHandoffState(db, id)) as Record<string, unknown>;
      const cfg = await getSupabaseAnonClient()
        ?.from("platform_config")
        .select("handoff_photo_min, handoff_photo_max")
        .maybeSingle();
      return {
        ...state,
        photoLimits:
          typeof cfg?.data?.handoff_photo_min === "number" && typeof cfg.data.handoff_photo_max === "number"
            ? { min: cfg.data.handoff_photo_min, max: cfg.data.handoff_photo_max }
            : { min: 1, max: 6 },
        clock: { serverNow: new Date().toISOString() },
      };
    },
    "state",
  );
}
