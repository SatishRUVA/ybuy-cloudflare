import { z } from "zod";
import { callRpc } from "@/lib/handoff/service";
import type { RpcClient, SearchResult } from "./service";

const Row = z.object({
  id: z.uuid(),
  title: z.string(),
  category_slug_out: z.string().nullable(),
  category_name: z.string().nullable(),
  daily_rate_cents: z.number().int(),
  approx_area: z.string().nullable(),
  delivery_enabled: z.boolean(),
  trip_fee_cents: z.number().int().nullable(),
  bidding_enabled: z.boolean(),
  photo_path: z.string().nullable(),
  rating_avg: z.coerce.number().nullable(),
  rating_count: z.coerce.number().int(),
});

/** The caller's saved, still-published listings as search cards (no distance: it's not a search). */
export async function getSavedCards(db: RpcClient): Promise<SearchResult[]> {
  const rows = z.array(Row).parse((await callRpc(db, "saved_listing_cards", {})) ?? []);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    categorySlug: r.category_slug_out,
    categoryName: r.category_name,
    dailyRateCents: r.daily_rate_cents,
    area: r.approx_area,
    lat: null,
    lng: null,
    distanceMeters: null,
    deliveryEnabled: r.delivery_enabled,
    tripFeeCents: r.trip_fee_cents,
    biddingEnabled: r.bidding_enabled,
    photoPath: r.photo_path,
    ratingAvg: r.rating_avg,
    ratingCount: r.rating_count,
  }));
}
