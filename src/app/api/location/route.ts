import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  LOCATION_COOKIE,
  ONE_YEAR_SECONDS,
  RECENT_COOKIE,
  RECENT_COOKIE_SECONDS,
  parsePlace,
  parsePlaces,
  recordRecent,
  remembersAsRecent,
  type Place,
  type PlaceSource,
} from "@/lib/location/places";
import { ipGuess, zipCity, zipKnown } from "@/lib/location/server";
import { getSearchOptions } from "@/lib/search/service";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "private, no-store" };
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE });

type CookieStore = Awaited<ReturnType<typeof cookies>>;
const cookieOptions = (request: Request, maxAge: number) => ({
  path: "/",
  maxAge,
  sameSite: "lax" as const,
  secure: new URL(request.url).protocol === "https:",
});

async function signedInClient() {
  const db = await getSupabaseServerClient();
  if (!db) return null;
  const { data } = await db.auth.getUser();
  return data.user ? { db, userId: data.user.id } : null;
}

function writeRecentCookie(store: CookieStore, request: Request, list: Place[]) {
  if (list.length === 0) store.delete(RECENT_COOKIE);
  else
    store.set(RECENT_COOKIE, JSON.stringify(list), cookieOptions(request, RECENT_COOKIE_SECONDS));
}

/**
 * GET /api/location → { place, source, saved, recent }.
 * place: the saved place (cookie `ybuy_loc`, else the signed-in profile), else the IP guess, else
 * the default market from config. `saved` is false for the two guesses. On the first request after
 * sign-in the signed-out recent places (cookie) are merged into the profile and the cookie dropped.
 */
export async function GET(request: Request) {
  const store = await cookies();
  const session = await signedInClient();
  const cookiePlace = parsePlace(store.get(LOCATION_COOKIE)?.value);
  const cookieRecent = parsePlaces(store.get(RECENT_COOKIE)?.value);

  let profilePlace: Place | null = null;
  let recent = cookieRecent;
  if (session) {
    const { data } = await session.db
      .from("profiles")
      .select("city, postal_code, recent_places")
      .eq("id", session.userId)
      .maybeSingle();
    const row = data as {
      city: string | null;
      postal_code: string | null;
      recent_places?: unknown;
    } | null;
    const zip = row?.postal_code?.slice(0, 5);
    if (zip && /^\d{5}$/.test(zip)) profilePlace = { city: row?.city ?? null, zip };
    recent = parsePlaces(row?.recent_places ?? []);
    if (cookieRecent.length > 0) {
      const { data: merged, error } = await session.db.rpc("merge_recent_places", {
        p_places: cookieRecent,
      });
      if (!error) {
        recent = parsePlaces(merged);
        store.delete(RECENT_COOKIE);
      }
    }
  } else if (cookieRecent.length > 0) {
    // Sliding expiry: every visit keeps the signed-out list for another 30 days.
    writeRecentCookie(store, request, cookieRecent);
  }

  const saved = cookiePlace ?? profilePlace;
  if (saved) return json({ place: saved, source: "saved", saved: true, recent });

  const anon = getSupabaseAnonClient();
  const guess = ipGuess(request.headers);
  if (guess && anon) {
    try {
      if (await zipKnown(anon, guess.zip))
        return json({ place: guess, source: "ip", saved: false, recent });
    } catch (err) {
      console.error("[location] ip zip check failed", err);
    }
  }
  if (anon) {
    try {
      const options = await getSearchOptions(anon);
      return json({ place: options.defaultPlace, source: "default", saved: false, recent });
    } catch (err) {
      console.error("[location] default place failed", err);
    }
  }
  return json({ place: null, source: "default", saved: false, recent });
}

const SOURCES = [
  "typed",
  "selected",
  "zip",
  "recent",
  "gps",
  "confirm",
] as const satisfies readonly PlaceSource[];
const Body = z.union([
  z.strictObject({
    zip: z.string().regex(/^\d{5}$/),
    city: z.string().trim().max(60).nullable().optional(),
    source: z.enum(SOURCES),
  }),
  // Browser location: reduced to the nearest ZIP here; the coordinates are not kept.
  z.strictObject({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    source: z.literal("gps"),
  }),
]);

/**
 * POST /api/location { zip, city?, source } | { lat, lng, source: "gps" } → { place, recent }.
 * Saves the place (cookie `ybuy_loc`, and the profile when signed in) and records it as a recent
 * place when it was the person's own choice. 400 · 404 unknown_zip · 503
 */
export async function POST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const anon = getSupabaseAnonClient();
  if (!anon) return json({ error: "location_unavailable" }, 503);
  const body = parsed.data;

  let place: Place;
  if ("lat" in body) {
    const admin = getSupabaseAdminClient();
    if (!admin) return json({ error: "location_unavailable" }, 503);
    const { data, error } = await admin.rpc("nearest_zip", { p_lat: body.lat, p_lng: body.lng });
    if (error || typeof data !== "string") return json({ error: "unknown_zip" }, 404);
    place = { city: null, zip: data };
  } else {
    place = { city: body.city || null, zip: body.zip };
    try {
      if (!(await zipKnown(anon, place.zip))) return json({ error: "unknown_zip" }, 404);
    } catch (err) {
      console.error("[location] zip check failed", err);
      return json({ error: "location_failed" }, 502);
    }
  }
  // A typed ZIP or a GPS fix carries no city: name it so the UI never shows a bare ZIP.
  if (!place.city) place = { ...place, city: await zipCity(request, place.zip) };

  const store = await cookies();
  // A GPS fix only feeds the recent list; it doesn't replace the place the person picked.
  if (body.source !== "gps")
    store.set(LOCATION_COOKIE, JSON.stringify(place), cookieOptions(request, ONE_YEAR_SECONDS));

  const session = await signedInClient();
  if (session) {
    const { data, error } =
      body.source === "gps"
        ? await session.db.rpc("merge_recent_places", { p_places: [place] })
        : await session.db.rpc("remember_place", {
            p_city: place.city,
            p_zip: place.zip,
            p_add_recent: remembersAsRecent(body.source),
          });
    if (error) {
      console.error("[location] profile save failed", error.message);
      return json({ error: "location_failed" }, 502);
    }
    return json({ place, recent: parsePlaces(data) });
  }

  let max: number;
  try {
    max = (await getSearchOptions(anon)).recentPlacesMax;
  } catch (err) {
    console.error("[location] options failed", err);
    return json({ place, recent: parsePlaces(store.get(RECENT_COOKIE)?.value) });
  }
  const recent = recordRecent(
    parsePlaces(store.get(RECENT_COOKIE)?.value),
    place,
    body.source,
    max,
  );
  writeRecentCookie(store, request, recent);
  return json({ place, recent });
}

/** DELETE /api/location → { recent: [] }. Clears the recent places (cookie and profile). */
export async function DELETE() {
  const store = await cookies();
  store.delete(RECENT_COOKIE);
  const session = await signedInClient();
  if (session) {
    const { error } = await session.db.rpc("clear_recent_places");
    if (error) return json({ error: "location_failed" }, 502);
  }
  return json({ recent: [] });
}
