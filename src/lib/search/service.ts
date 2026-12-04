import { z } from "zod";
import type { SearchFilters } from "./filters";

/** Minimal slice of the Supabase client the search service needs (easy to fake in tests). */
export type RpcClient = {
  rpc(
    fn: string,
    args?: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export const SearchResultSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  categorySlug: z.string().nullable(),
  categoryName: z.string().nullable(),
  dailyRateCents: z.number().int(),
  /** Public, approximate area label ("Dundee"). Never an address. */
  area: z.string().nullable(),
  /** Rounded (about 1 km) coordinates used for the map. */
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  distanceMeters: z.number().nullable(),
  deliveryEnabled: z.boolean(),
  tripFeeCents: z.number().int().nullable(),
  biddingEnabled: z.boolean(),
  photoPath: z.string().nullable(),
  /** Revealed reviews only; null or absent when there are none. */
  ratingAvg: z.number().nullable().optional(),
  ratingCount: z.number().int().optional(),
  /** ISO date when the listing opens, only when that is still ahead. */
  availableFrom: z.string().nullable().optional(),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;

export const SearchResponseSchema = z.object({
  results: z.array(SearchResultSchema),
  total: z.number().int().nonnegative(),
  page: z.number().int().positive(),
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

export const SearchOptionsSchema = z.object({
  categories: z.array(z.object({ slug: z.string(), name: z.string() })),
  defaultCenter: z.object({ lat: z.number(), lng: z.number(), label: z.string() }),
  /** Default market: the fallback place when there is no saved place and no IP guess. */
  defaultPlace: z.object({ city: z.string(), zip: z.string() }),
  recentPlacesMax: z.number().int().positive(),
  defaultRadiusMiles: z.number(),
  maxRadiusMiles: z.number(),
  pageSize: z.number().int().positive(),
  maxDailyRateCents: z.number().int().nonnegative(),
});
export type SearchOptions = z.infer<typeof SearchOptionsSchema>;

const RowSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  category_slug_out: z.string().nullable(),
  category_name: z.string().nullable(),
  daily_rate_cents: z.number().int(),
  approx_area: z.string().nullable(),
  approx_lat: z.number().nullable(),
  approx_lng: z.number().nullable(),
  distance_meters: z.number().nullable(),
  delivery_enabled: z.boolean(),
  trip_fee_cents: z.number().int().nullable(),
  bidding_enabled: z.boolean(),
  photo_path: z.string().nullable(),
  rating_avg: z.coerce.number().nullable().default(null),
  rating_count: z.coerce.number().int().default(0),
  available_from: z.string().nullable().default(null),
  total_count: z.coerce.number().int(),
});

const METERS_PER_MILE = 1609.344;

/** URL filters (dollars, miles) to the RPC's arguments (cents). */
export function buildRpcArgs(f: SearchFilters, pageSize?: number): Record<string, unknown> {
  return {
    q: f.q ?? null,
    center_lat: f.lat ?? null,
    center_lng: f.lng ?? null,
    zip_code: f.zip ?? null,
    radius_miles: f.dist ?? null,
    start_date: f.from ?? null,
    end_date: f.to ?? null,
    min_price_cents: f.min !== undefined ? f.min * 100 : null,
    max_price_cents: f.max !== undefined ? f.max * 100 : null,
    category_slug: f.cat ?? null,
    delivery_only: f.delivery ?? false,
    bidding_only: f.bidding ?? false,
    sort_by: f.sort ?? "relevance",
    page_size: pageSize ?? null,
    page_number: f.page ?? 1,
  };
}

export class SearchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SearchError";
  }
}

export async function searchListings(
  client: RpcClient,
  filters: SearchFilters,
): Promise<SearchResponse> {
  const { data, error } = await client.rpc("search_listings", buildRpcArgs(filters));
  if (error) throw new SearchError(error.message);
  const rows = z.array(RowSchema).parse(data ?? []);
  return {
    results: rows.map((r) => ({
      id: r.id,
      title: r.title,
      categorySlug: r.category_slug_out,
      categoryName: r.category_name,
      dailyRateCents: r.daily_rate_cents,
      area: r.approx_area,
      lat: r.approx_lat,
      lng: r.approx_lng,
      distanceMeters: r.distance_meters,
      deliveryEnabled: r.delivery_enabled,
      tripFeeCents: r.trip_fee_cents,
      biddingEnabled: r.bidding_enabled,
      photoPath: r.photo_path,
      ratingAvg: r.rating_avg,
      ratingCount: r.rating_count,
      availableFrom: r.available_from,
    })),
    total: rows[0]?.total_count ?? 0,
    page: filters.page ?? 1,
  };
}

export async function getSearchOptions(client: RpcClient): Promise<SearchOptions> {
  const { data, error } = await client.rpc("search_filter_options");
  if (error) throw new SearchError(error.message);
  return SearchOptionsSchema.parse(data);
}

export const metersToMiles = (m: number) => m / METERS_PER_MILE;
