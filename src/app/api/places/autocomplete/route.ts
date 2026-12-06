import { NextResponse } from "next/server";
import { z } from "zod";
import { getPlacesEnv } from "@/lib/env.server";
import { fetchSuggestions, PlacesError } from "@/lib/places/google";
import { getPlacesConfig, NO_STORE, placesCallerKey, placesRateOk } from "@/lib/places/guard";
import { PLACE_KINDS } from "@/lib/places/types";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

const Body = z.strictObject({
  input: z.string().trim().min(1).max(120),
  sessionToken: z.uuid(),
  kind: z.enum(PLACE_KINDS),
});

/**
 * POST /api/places/autocomplete { input, sessionToken, kind } → { suggestions }.
 * Google Places API (New) through the server so GOOGLE_MAPS_API_KEY stays secret. Open to signed-out
 * visitors (search); rate limited per user or IP. Any failure returns an error the UI treats as
 * "no suggestions": typing by hand still works.
 * 200 · 400 · 429 · 502 · 503
 */
export async function POST(request: Request) {
  const { googleMapsApiKey, googlePlacesApiBase } = getPlacesEnv();
  if (!googleMapsApiKey) return json({ error: "places_unavailable", suggestions: [] }, 503);
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const [config, callerKey] = await Promise.all([getPlacesConfig(), placesCallerKey(request)]);
  if (parsed.data.input.length < config.minChars) return json({ suggestions: [] });
  if (!(await placesRateOk(request, callerKey))) return json({ error: "rate_limited", suggestions: [] }, 429);
  try {
    const suggestions = await fetchSuggestions(
      { apiKey: googleMapsApiKey, apiBase: googlePlacesApiBase },
      { ...parsed.data, countries: config.countries },
    );
    return json({ suggestions });
  } catch (err) {
    if (!(err instanceof PlacesError)) throw err;
    console.error("[places] autocomplete failed", err.message);
    return json({ error: "places_failed", suggestions: [] }, 502);
  }
}
