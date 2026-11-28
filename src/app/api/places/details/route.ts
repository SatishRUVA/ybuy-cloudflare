import { NextResponse } from "next/server";
import { z } from "zod";
import { getPlacesEnv } from "@/lib/env.server";
import { fetchPlace, PlacesError } from "@/lib/places/google";
import { NO_STORE, placesRateOk } from "@/lib/places/guard";
import { PLACE_KINDS, type PlaceDetails } from "@/lib/places/types";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

const Query = z.strictObject({
  placeId: z.string().regex(/^[A-Za-z0-9_-]{10,300}$/),
  sessionToken: z.uuid(),
  kind: z.enum(PLACE_KINDS),
  listingId: z.uuid().optional(),
});

/**
 * GET /api/places/details?placeId&sessionToken&kind[&listingId] → the chosen place's address parts.
 * Ends the autocomplete session (billed as one session). Fields requested: id, addressComponents,
 * location. Coordinates stay on the server: with `listingId` they feed one advisory delivery-radius
 * check and are then dropped. Nothing from Google is stored except the place ID.
 * 200 · 400 · 429 · 502 · 503
 */
export async function GET(request: Request) {
  const { googleMapsApiKey, googlePlacesApiBase } = getPlacesEnv();
  if (!googleMapsApiKey) return json({ error: "places_unavailable" }, 503);
  const parsed = Query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  if (!(await placesRateOk(request))) return json({ error: "rate_limited" }, 429);
  try {
    const place = await fetchPlace(
      { apiKey: googleMapsApiKey, apiBase: googlePlacesApiBase },
      parsed.data,
    );
    let within: boolean | null = null;
    const admin = getSupabaseAdminClient();
    if (parsed.data.listingId && admin && place.lat != null && place.lng != null) {
      const { data, error } = await admin.rpc("listing_delivery_point_check", {
        target: parsed.data.listingId,
        p_lat: place.lat,
        p_lng: place.lng,
      });
      if (!error && typeof data === "boolean") within = data;
    }
    // City and neighborhood picks carry no ZIP: use the nearest one from our own centroids.
    let zip = place.zip.slice(0, 5);
    if (!zip && parsed.data.kind !== "address" && admin && place.lat != null && place.lng != null) {
      const { data } = await admin.rpc("nearest_zip", { p_lat: place.lat, p_lng: place.lng });
      if (typeof data === "string") zip = data;
    }
    const body: PlaceDetails = {
      placeId: place.placeId || parsed.data.placeId,
      street: place.street,
      city: place.city,
      state: place.state,
      zip,
      neighborhood: place.neighborhood,
      withinDeliveryArea: within,
    };
    return json(body);
  } catch (err) {
    if (!(err instanceof PlacesError)) throw err;
    console.error("[places] details failed", err.message);
    return json({ error: "places_failed" }, 502);
  }
}
