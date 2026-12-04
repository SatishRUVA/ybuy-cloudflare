import "server-only";
import type { PlaceKind, PlaceSuggestion } from "./types";

/** Google Places API (New): server calls only. The key never leaves the server. */

export class PlacesError extends Error {
  constructor(
    readonly kind: "unavailable" | "upstream",
    message?: string,
  ) {
    super(message ?? kind);
  }
}

/** Primary types per field. Addresses: street-level results; city/place: broader areas. */
const PRIMARY_TYPES: Record<PlaceKind, string[]> = {
  address: ["street_address", "premise", "subpremise"],
  city: ["locality", "postal_code"],
  place: ["locality", "postal_code", "neighborhood", "sublocality"],
};

type Auth = { apiKey: string; apiBase: string };

async function call(url: string, init: RequestInit & { fieldMask: string }, auth: Auth) {
  const { fieldMask, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": auth.apiKey,
        "x-goog-fieldmask": fieldMask,
      },
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new PlacesError("upstream", "network");
  }
  if (!res.ok) throw new PlacesError("upstream", `status ${res.status}`);
  return res.json() as Promise<unknown>;
}

type Prediction = {
  placePrediction?: {
    placeId?: string;
    text?: { text?: string };
    structuredFormat?: { mainText?: { text?: string }; secondaryText?: { text?: string } };
  };
};

export async function fetchSuggestions(
  auth: Auth,
  args: { input: string; sessionToken: string; kind: PlaceKind; countries: string[] },
): Promise<PlaceSuggestion[]> {
  const data = (await call(
    `${auth.apiBase}/v1/places:autocomplete`,
    {
      method: "POST",
      // Only the fields we show: keeps the response small.
      fieldMask:
        "suggestions.placePrediction.placeId,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat",
      body: JSON.stringify({
        input: args.input,
        sessionToken: args.sessionToken,
        includedRegionCodes: args.countries,
        includedPrimaryTypes: PRIMARY_TYPES[args.kind],
        languageCode: "en",
      }),
    },
    auth,
  )) as { suggestions?: Prediction[] };
  const out: PlaceSuggestion[] = [];
  for (const s of data.suggestions ?? []) {
    const p = s.placePrediction;
    if (!p?.placeId) continue;
    const main = p.structuredFormat?.mainText?.text ?? p.text?.text ?? "";
    if (!main) continue;
    out.push({
      placeId: p.placeId,
      main,
      secondary: p.structuredFormat?.secondaryText?.text ?? "",
    });
  }
  return out.slice(0, 5);
}

type Component = { longText?: string; shortText?: string; types?: string[] };

export type ParsedPlace = {
  placeId: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  neighborhood: string;
  lat: number | null;
  lng: number | null;
};

export function parsePlace(raw: {
  id?: string;
  addressComponents?: Component[];
  location?: { latitude?: number; longitude?: number };
}): ParsedPlace {
  const find = (type: string) => raw.addressComponents?.find((c) => c.types?.includes(type));
  const number = find("street_number")?.longText ?? "";
  const route = find("route")?.shortText ?? find("route")?.longText ?? "";
  const city =
    find("locality")?.longText ??
    find("postal_town")?.longText ??
    find("sublocality_level_1")?.longText ??
    "";
  return {
    placeId: raw.id ?? "",
    street: [number, route].filter(Boolean).join(" "),
    city,
    state: find("administrative_area_level_1")?.shortText ?? "",
    zip: find("postal_code")?.longText ?? "",
    neighborhood: find("neighborhood")?.longText ?? find("sublocality")?.longText ?? "",
    lat: raw.location?.latitude ?? null,
    lng: raw.location?.longitude ?? null,
  };
}

/** The city Google files a US ZIP under ("75201" → "Dallas"), or null. One Text Search call. */
export async function fetchZipCity(
  auth: Auth,
  args: { zip: string; country: string },
): Promise<string | null> {
  const data = (await call(
    `${auth.apiBase}/v1/places:searchText`,
    {
      method: "POST",
      fieldMask: "places.addressComponents",
      body: JSON.stringify({
        textQuery: args.zip,
        includedType: "postal_code",
        regionCode: args.country,
        languageCode: "en",
      }),
    },
    auth,
  )) as { places?: Parameters<typeof parsePlace>[0][] };
  const first = data.places?.[0];
  if (!first) return null;
  const parsed = parsePlace(first);
  return parsed.zip.startsWith(args.zip) && parsed.city ? parsed.city.slice(0, 60) : null;
}

export async function fetchPlace(
  auth: Auth,
  args: { placeId: string; sessionToken: string },
): Promise<ParsedPlace> {
  const url = `${auth.apiBase}/v1/places/${encodeURIComponent(args.placeId)}?sessionToken=${encodeURIComponent(args.sessionToken)}`;
  // Essentials fields only: id, addressComponents, location.
  const data = await call(url, { method: "GET", fieldMask: "id,addressComponents,location" }, auth);
  return parsePlace(data as Parameters<typeof parsePlace>[0]);
}
