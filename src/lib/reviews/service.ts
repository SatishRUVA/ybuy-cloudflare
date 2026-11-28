import { callRpc } from "@/lib/handoff/service";
import type { RpcClient } from "@/lib/search/service";
import { BookingReviewSchema, PublicProfileSchema, ReviewListSchema, type ReviewList } from "./schema";

/** Phase 10a. Window, reveal and who may review live in the database. */
export const getBookingReview = async (db: RpcClient, bookingId: string) =>
  BookingReviewSchema.parse(await callRpc(db, "get_booking_review", { target: bookingId }));

export const submitReview = async (db: RpcClient, bookingId: string, rating: number, body?: string) =>
  BookingReviewSchema.parse(
    await callRpc(db, "submit_review", { target: bookingId, p_rating: rating, p_body: body ?? null }),
  );

export const listReviews = async (db: RpcClient, kind: "listing" | "owner" | "renter", id: string, limit = 20) =>
  ReviewListSchema.parse(await callRpc(db, "list_reviews", { p_kind: kind, p_id: id, p_limit: limit }));

export const getPublicProfile = async (db: RpcClient, id: string) => {
  const data = await callRpc(db, "public_profile", { p_id: id });
  return data ? PublicProfileSchema.parse(data) : null;
};

const EMPTY: ReviewList = { average: null, count: 0, items: [], ownerId: null, owner: null };

/** Public reviews for a listing page (anon, cacheable). A failure shows "no reviews", not an error page. */
export async function getListingReviews(listingId: string): Promise<ReviewList> {
  const { getSupabaseAnonClient } = await import("@/lib/supabase/anon");
  const client = getSupabaseAnonClient();
  if (!client) return EMPTY;
  try {
    return await listReviews(client, "listing", listingId);
  } catch (err) {
    console.error("[reviews] listing reviews failed", { listingId, err });
    return EMPTY;
  }
}
