import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import {
  BadgesSchema,
  BookingDetailSchema,
  OwnerAuctionsSchema,
  OwnerBookingRequestsSchema,
  OwnerBookingsSchema,
  OwnerListingsSchema,
  OwnerSummarySchema,
  PAGE_SIZE,
  RenterBidsSchema,
  RenterBookingsSchema,
  RenterCountsSchema,
  SavedItemsSchema,
  type BookingDetail,
  type RenterTab,
} from "./schema";

/**
 * Server-side reads for the dashboards. Every call is a SECURITY DEFINER function that filters on
 * the caller's auth.uid() (see 20261203120000_dashboards.sql), so the browser never receives, or
 * filters, anyone else's rows. A failed call throws; pages show their error state.
 */
export class DashboardError extends Error {
  constructor(
    readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "DashboardError";
  }
}

async function rpc<S extends z.ZodType>(
  db: SupabaseClient,
  fn: string,
  args: Record<string, unknown>,
  schema: S,
): Promise<z.infer<S>> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (error.code === "42501") throw new DashboardError("unauthorized");
    console.error("[dashboard] rpc failed", { fn, message: error.message });
    throw new DashboardError("failed", error.message);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    console.error("[dashboard] unexpected shape", { fn, issues: parsed.error.issues.slice(0, 3) });
    throw new DashboardError("failed", "unexpected response");
  }
  return parsed.data;
}

const pageArgs = (page: number) => ({ p_limit: PAGE_SIZE, p_offset: (Math.max(page, 1) - 1) * PAGE_SIZE });

export function getRenterTab(db: SupabaseClient, tab: RenterTab, page: number) {
  if (tab === "bids") return rpc(db, "dashboard_renter_bids", pageArgs(page), RenterBidsSchema);
  if (tab === "saved") return rpc(db, "dashboard_renter_saved", pageArgs(page), SavedItemsSchema);
  return rpc(db, "dashboard_renter_bookings", { p_tab: tab, ...pageArgs(page) }, RenterBookingsSchema);
}

export const getRenterCounts = (db: SupabaseClient) =>
  rpc(db, "dashboard_renter_counts", {}, RenterCountsSchema);

export async function getRenterBookingDetail(
  db: SupabaseClient,
  id: string,
): Promise<BookingDetail | null> {
  const { data, error } = await db.rpc("get_renter_booking_detail", { target: id });
  if (error) {
    if (error.code === "42501") throw new DashboardError("unauthorized");
    console.error("[dashboard] booking detail failed", { message: error.message });
    throw new DashboardError("failed", error.message);
  }
  if (data === null) return null;
  const parsed = BookingDetailSchema.safeParse(data);
  if (!parsed.success) throw new DashboardError("failed", "unexpected response");
  return parsed.data;
}

export const getOwnerSummary = (db: SupabaseClient) =>
  rpc(db, "dashboard_owner_summary", {}, OwnerSummarySchema);
export const getOwnerListings = (db: SupabaseClient, page: number) =>
  rpc(db, "dashboard_owner_listings", pageArgs(page), OwnerListingsSchema);
export const getOwnerBookings = (db: SupabaseClient, page: number) =>
  rpc(db, "dashboard_owner_bookings", pageArgs(page), OwnerBookingsSchema);
export const getOwnerAuctions = (db: SupabaseClient, page: number) =>
  rpc(db, "dashboard_owner_auctions", pageArgs(page), OwnerAuctionsSchema);
export const getOwnerBookingRequests = (db: SupabaseClient) =>
  rpc(db, "dashboard_owner_booking_requests", { p_limit: 50 }, OwnerBookingRequestsSchema);
export const getBadges = (db: SupabaseClient) => rpc(db, "dashboard_badges", {}, BadgesSchema);
