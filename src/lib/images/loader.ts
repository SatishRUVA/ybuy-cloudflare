import { imageBaseUrl, variantUrl } from "./variants";

type LoaderArgs = { src: string; width: number; quality?: number };

/**
 * next/image custom loader (configured in next.config.ts).
 * - Absolute URLs and root-relative static assets are returned unchanged.
 * - Storage keys are mapped to their pre-sized variant.
 */
export default function imageLoader({ src, width }: LoaderArgs): string {
  if (/^(https?:|data:|blob:)/.test(src) || src.startsWith("/")) return src;
  const base = imageBaseUrl(process.env.NEXT_PUBLIC_IMAGE_BASE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (!base) return src;
  return variantUrl(base, src, width);
}
