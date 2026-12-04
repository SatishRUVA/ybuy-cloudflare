import { z } from "zod";

/** A search area: city + ZIP only, never coordinates. `city` is null for a bare ZIP. */
export type Place = { city: string | null; zip: string };

/**
 * How a place became current. Only a person's own choice is remembered as a recent place: the
 * automatic guesses (`ip`, `default`) and "Yes, looks right" (`confirm`) never are.
 */
export type PlaceSource =
  "typed" | "selected" | "zip" | "recent" | "gps" | "confirm" | "ip" | "default" | "saved";

export const LOCATION_COOKIE = "ybuy_loc";
export const RECENT_COOKIE = "ybuy_recent";
export const PROMPTED_COOKIE = "ybuy_loc_prompted";
export const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;
export const RECENT_COOKIE_SECONDS = 30 * 24 * 60 * 60;

const ZIP = /^\d{5}$/;
const PlaceSchema = z.object({
  city: z.string().trim().min(1).max(60).nullable().optional().catch(null),
  zip: z.string().regex(ZIP),
});

export function toPlace(raw: unknown): Place | null {
  const parsed = PlaceSchema.safeParse(raw);
  return parsed.success ? { city: parsed.data.city ?? null, zip: parsed.data.zip } : null;
}

/** Valid entries only, from a cookie value or the profile column. */
export function parsePlaces(raw: unknown): Place[] {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.map(toPlace).filter((p): p is Place => p !== null);
}

export function parsePlace(raw: string | undefined | null): Place | null {
  if (!raw) return null;
  try {
    return toPlace(JSON.parse(raw));
  } catch {
    return null;
  }
}

export const remembersAsRecent = (source: PlaceSource) =>
  source === "typed" ||
  source === "selected" ||
  source === "zip" ||
  source === "recent" ||
  source === "gps";

/** Newest first, one entry per ZIP (the newest wins), at most `max`. */
export function normalizeRecent(list: Place[], max: number): Place[] {
  const seen = new Set<string>();
  const out: Place[] = [];
  for (const p of list) {
    if (out.length >= max) break;
    if (seen.has(p.zip)) continue;
    seen.add(p.zip);
    out.push(p);
  }
  return out;
}

/** The list after the person lands on `place` via `source`. Guesses and confirmations change nothing. */
export function recordRecent(
  list: Place[],
  place: Place,
  source: PlaceSource,
  max: number,
): Place[] {
  if (!remembersAsRecent(source)) return list;
  return normalizeRecent([place, ...list], max);
}

/** Sign-in: places chosen while signed out go in front of the ones saved on the profile. */
export function mergeRecent(signedOut: Place[], saved: Place[], max: number): Place[] {
  return normalizeRecent([...signedOut, ...saved], max);
}

/** Chips to show: every recent place except the current one. */
export function recentChips(list: Place[], current: Place | null): Place[] {
  return current ? list.filter((p) => p.zip !== current.zip) : list;
}

/** "Irving", or the ZIP when the city is unknown. People see the city, never the ZIP alongside it. */
export const placeName = (p: Place) => p.city ?? p.zip;
