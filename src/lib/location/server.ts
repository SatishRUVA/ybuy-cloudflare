import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPlacesEnv } from "@/lib/env.server";
import { fetchZipCity } from "@/lib/places/google";
import { getPlacesConfig, placesRateOk } from "@/lib/places/guard";
import type { Place } from "./places";

/**
 * Best-effort IP guess of the visitor's area. `DEV_GEO_ZIP` (and optional `DEV_GEO_CITY`) stand
 * in for the CDN headers in development and e2e. Never set them on a hosted deployment.
 */
export function ipGuess(headers: Headers): Place | null {
  const devZip = process.env.DEV_GEO_ZIP;
  if (devZip && /^\d{5}$/.test(devZip))
    return { zip: devZip, city: process.env.DEV_GEO_CITY || null };
  // Cloudflare "visitor location headers" managed transform, then Vercel.
  const zip = (headers.get("cf-postal-code") ?? headers.get("x-vercel-ip-postal-code") ?? "").slice(
    0,
    5,
  );
  if (!/^\d{5}$/.test(zip)) return null;
  const rawCity = headers.get("cf-ipcity") ?? headers.get("x-vercel-ip-city");
  let city: string | null = null;
  if (rawCity) {
    try {
      city = decodeURIComponent(rawCity).trim().slice(0, 60) || null;
    } catch {
      city = null;
    }
  }
  return { zip, city };
}

/** True when the ZIP is one we can search around (zip_centroids). */
export async function zipKnown(client: SupabaseClient, zip: string): Promise<boolean> {
  const { data, error } = await client.from("zip_centroids").select("zip").eq("zip", zip).limit(1);
  if (error) throw new Error(error.message);
  return (data?.length ?? 0) > 0;
}

/** Best-effort city name for a ZIP from Google, so people see "Dallas" rather than "75201". */
export async function zipCity(request: Request, zip: string): Promise<string | null> {
  const { googleMapsApiKey, googlePlacesApiBase } = getPlacesEnv();
  if (!googleMapsApiKey) return null;
  try {
    if (!(await placesRateOk(request))) return null;
    const { countries } = await getPlacesConfig();
    return await fetchZipCity(
      { apiKey: googleMapsApiKey, apiBase: googlePlacesApiBase },
      { zip, country: countries[0] ?? "us" },
    );
  } catch (err) {
    console.error("[location] zip city lookup failed", err instanceof Error ? err.message : err);
    return null;
  }
}
