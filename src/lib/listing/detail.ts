import { cache } from "react";
import { z } from "zod";
import { publicEnv } from "@/lib/env";
import { imageBaseUrl, variantUrl } from "@/lib/images/variants";
import { DateRangeSchema, DiscountTierSchema } from "@/lib/quote/schema";
import type { RpcClient } from "@/lib/search/service";

/** Output of the `get_listing_detail` RPC (public data only; approximate location). */
export const ListingDetailSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  description: z.string(),
  biddingEnabled: z.boolean(),
  bookingMode: z.enum(["instant", "request"]).default("instant"),
  /** `closed` listings are shown as unavailable; only published and closed are served. */
  status: z.enum(["published", "closed"]).default("published"),
  /** The listing window (docs/listing-rules.md). Null on listings published before windows existed. */
  opensOn: z.string().nullish(),
  closesOn: z.string().nullish(),
  noticeDays: z.number().int().nullish(),
  area: z.string().nullable(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  publishedAt: z.string().nullable(),
  updatedAt: z.string(),
  category: z.object({ slug: z.string(), name: z.string() }).nullable(),
  // Capped at platform_config.max_listing_photos by get_listing_detail.
  photos: z.array(z.object({ path: z.string(), alt: z.string().nullable() })),
  dailyRateCents: z.number().int().positive(),
  totalUnits: z.number().int().nonnegative(),
  discountTiers: z.array(DiscountTierSchema),
  handoff: z.object({
    pickupArea: z.string(),
    deliveryEnabled: z.boolean(),
    tripFeeCents: z.number().int().nullable(),
    deliveryRadiusMiles: z.number().nullable(),
    installationOffered: z.boolean(),
    installationFeeCents: z.number().int().nullable(),
  }),
  blockedRanges: z.array(DateRangeSchema),
  owner: z
    .object({
      firstName: z.string().nullable(),
      lastInitial: z.string().nullable(),
      avatarPath: z.string().nullable(),
      city: z.string().nullable(),
      memberSince: z.string(),
    })
    .nullable(),
  /** Hold for one unit; the quote multiplies it by the units booked. */
  holdAmountCents: z.number().int().nonnegative(),
  maxRentalDays: z.number().int().positive(),
  similar: z.array(
    z.object({
      id: z.uuid(),
      title: z.string(),
      area: z.string().nullable(),
      dailyRateCents: z.number().int(),
      photoPath: z.string().nullable(),
    }),
  ),
});
export type ListingDetail = z.infer<typeof ListingDetailSchema>;

export class ListingLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ListingLoadError";
  }
}

const UUID = z.uuid();

/** Null when the id is malformed or the listing isn't published. Throws on database errors. */
export async function fetchListingDetail(
  client: RpcClient,
  id: string,
): Promise<ListingDetail | null> {
  if (!UUID.safeParse(id).success) return null;
  const { data, error } = await client.rpc("get_listing_detail", { target: id });
  if (error) throw new ListingLoadError(error.message);
  if (data === null || data === undefined) return null;
  return ListingDetailSchema.parse(data);
}

/** Per-request memo so generateMetadata and the page share one RPC. */
export const getListingDetail = cache(async (id: string) => {
  const { getSupabaseAnonClient } = await import("@/lib/supabase/anon");
  const client = getSupabaseAnonClient();
  if (!client) throw new ListingLoadError("Supabase is not configured");
  return fetchListingDetail(client, id);
});

/** Absolute URL of a listing photo variant (Open Graph, JSON-LD), or null without a base URL. */
export function absolutePhotoUrl(path: string, width = 1280): string | null {
  const base = imageBaseUrl(publicEnv.NEXT_PUBLIC_IMAGE_BASE_URL, publicEnv.NEXT_PUBLIC_SUPABASE_URL);
  return base ? variantUrl(base, path, width) : null;
}

/** Public avatar URL. Built here (not via lib/api/profile) so the page doesn't bundle supabase-js. */
export function ownerAvatarUrl(path: string | null): string | null {
  const base = publicEnv.NEXT_PUBLIC_SUPABASE_URL;
  return path && base ? `${base}/storage/v1/object/public/avatars/${path}` : null;
}

/** "Maya L." */
export function ownerDisplayName(owner: NonNullable<ListingDetail["owner"]>): string {
  const first = owner.firstName ?? "Owner";
  return owner.lastInitial ? `${first} ${owner.lastInitial}.` : first;
}
