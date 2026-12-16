import { z } from "zod";
import { BookingEarningsSchema, EarningsHistorySchema, type BookingEarnings, type EarningsHistory } from "@/lib/payments/earnings";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

type Db = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

/** Owner-scoped read-only data for the redesigned screens. Each loader returns null when unavailable. */

export async function loadBookingEarnings(db: Db, bookingId: string): Promise<BookingEarnings | null> {
  const { data, error } = await db.rpc("owner_booking_earnings", { p_booking: bookingId });
  if (error) {
    console.error("[owner] booking earnings unavailable", error.message);
    return null;
  }
  const parsed = BookingEarningsSchema.nullable().safeParse(data);
  return parsed.success ? parsed.data : null;
}

export async function loadEarningsHistory(db: Db, months = 6): Promise<EarningsHistory | null> {
  const { data, error } = await db.rpc("owner_earnings_history", { p_months: months });
  if (error) {
    console.error("[owner] earnings history unavailable", error.message);
    return null;
  }
  const parsed = EarningsHistorySchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

export const ListingMetricsSchema = z.array(
  z.object({
    listingId: z.uuid(),
    dailyRateCents: z.number().int().nullable(),
    upcomingCount: z.number().int(),
    paidOutCents: z.number().int(),
  }),
);
export type ListingMetrics = z.infer<typeof ListingMetricsSchema>[number];

export async function loadListingMetrics(db: Db): Promise<Map<string, ListingMetrics> | null> {
  const { data, error } = await db.rpc("owner_listing_metrics");
  if (error) {
    console.error("[owner] listing metrics unavailable", error.message);
    return null;
  }
  const parsed = ListingMetricsSchema.safeParse(data);
  return parsed.success ? new Map(parsed.data.map((m) => [m.listingId, m])) : null;
}

const Range = z.object({ startDate: z.string(), endDate: z.string() });
export const ListingCalendarSchema = z.object({
  bookings: z.array(
    Range.extend({
      bookingId: z.uuid(),
      status: z.string(),
      renterFirstName: z.string().nullable(),
      quantity: z.number().int(),
    }),
  ),
  requests: z.array(Range.extend({ bookingId: z.uuid() })),
  blocked: z.array(z.object({ startsOn: z.string(), endsOn: z.string() })),
});
export type ListingCalendar = z.infer<typeof ListingCalendarSchema>;

export async function loadListingCalendar(db: Db, listingId: string, from: string, to: string): Promise<ListingCalendar | null> {
  const { data, error } = await db.rpc("owner_listing_calendar", { p_listing: listingId, p_from: from, p_to: to });
  if (error) {
    console.error("[owner] listing calendar unavailable", error.message);
    return null;
  }
  const parsed = ListingCalendarSchema.nullable().safeParse(data);
  return parsed.success ? parsed.data : null;
}
