import { z } from "zod";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

type Db = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

const Leg = z.object({
  leg: z.enum(["pickup", "return"]),
  window_start: z.string().nullish(),
  window_end: z.string().nullish(),
  completed_at: z.string().nullish(),
});

const Row = z.object({
  created_at: z.string().nullish(),
  confirmed_at: z.string().nullish(),
  completed_at: z.string().nullish(),
  booking_legs: z.array(Leg).nullish(),
});

export type LegTimes = { windowStart: string | null; windowEnd: string | null; completedAt: string | null };
export type BookingTimeline = {
  bookedAt: string | null;
  confirmedAt: string | null;
  completedAt: string | null;
  pickup: LegTimes | null;
  return: LegTimes | null;
};

const legTimes = (legs: z.infer<typeof Leg>[], leg: "pickup" | "return"): LegTimes | null => {
  const l = legs.find((x) => x.leg === leg);
  return l ? { windowStart: l.window_start ?? null, windowEnd: l.window_end ?? null, completedAt: l.completed_at ?? null } : null;
};

/**
 * Actual booked, confirmed, handoff and completion times for one booking, read with the viewer's
 * session (row-level security limits it to the two parties). null when unavailable: the page then
 * shows the scheduled dates only.
 */
export async function loadBookingTimeline(db: Db, id: string): Promise<BookingTimeline | null> {
  const { data, error } = await db
    .from("bookings")
    .select("created_at, confirmed_at, completed_at, booking_legs(leg, window_start, window_end, completed_at)")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  const parsed = Row.safeParse(data);
  if (!parsed.success) return null;
  const r = parsed.data;
  const legs = r.booking_legs ?? [];
  return {
    bookedAt: r.created_at ?? null,
    confirmedAt: r.confirmed_at ?? null,
    completedAt: r.completed_at ?? null,
    pickup: legTimes(legs, "pickup"),
    return: legTimes(legs, "return"),
  };
}
