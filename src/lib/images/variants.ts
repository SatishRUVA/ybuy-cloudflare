/**
 * Listing photos are compressed in the browser at upload time and stored as fixed-width WebP
 * variants (JPEG fallback): `<key>/w<width>.webp`. The suffix is a lookup convention; the uploaded
 * Content-Type identifies the format. No runtime image transformation is used (Vercel Hobby image-optimization quota,
 * Supabase transforms are not on Free). See audit §4.
 */
export const IMAGE_VARIANT_WIDTHS = [320, 640, 960, 1280] as const;

export function pickVariantWidth(requested: number): number {
  for (const w of IMAGE_VARIANT_WIDTHS) {
    if (w >= requested) return w;
  }
  return IMAGE_VARIANT_WIDTHS[IMAGE_VARIANT_WIDTHS.length - 1] ?? requested;
}

/** Resolves a storage key (e.g. `listings/abc/0`) to the URL of its best-fit variant. */
export function variantUrl(baseUrl: string, key: string, width: number): string {
  const base = baseUrl.replace(/\/+$/, "");
  const cleanKey = key.replace(/^\/+/, "");
  return `${base}/${cleanKey}/w${pickVariantWidth(width)}.webp`;
}

/**
 * Public base URL of the `listing-photos` bucket. An explicit NEXT_PUBLIC_IMAGE_BASE_URL (CDN) wins;
 * otherwise it is derived from the Supabase project URL so photos work with no extra config.
 */
export function imageBaseUrl(imageBase: string | undefined, supabaseUrl: string | undefined): string | null {
  if (imageBase) return imageBase;
  return supabaseUrl ? `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/listing-photos` : null;
}
