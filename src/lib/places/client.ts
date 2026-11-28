import type { PlaceDetails, PlaceKind, PlaceSuggestion } from "./types";

/** Browser calls to our own /api/places routes. The Google key never reaches the browser. */

export type SuggestionsResult =
  | { ok: true; suggestions: PlaceSuggestion[] }
  | { ok: false; reason: "unavailable" | "failed" };

export async function loadSuggestions(
  args: { input: string; sessionToken: string; kind: PlaceKind },
  signal?: AbortSignal,
): Promise<SuggestionsResult> {
  try {
    const res = await fetch("/api/places/autocomplete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(args),
      signal,
      cache: "no-store",
    });
    if (res.status === 503) return { ok: false, reason: "unavailable" };
    if (!res.ok) return { ok: false, reason: "failed" };
    const data = (await res.json()) as { suggestions?: PlaceSuggestion[] };
    return { ok: true, suggestions: data.suggestions ?? [] };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export async function loadDetails(args: {
  placeId: string;
  sessionToken: string;
  kind: PlaceKind;
  listingId?: string;
}): Promise<PlaceDetails | null> {
  const params = new URLSearchParams({
    placeId: args.placeId,
    sessionToken: args.sessionToken,
    kind: args.kind,
    ...(args.listingId ? { listingId: args.listingId } : {}),
  });
  try {
    const res = await fetch(`/api/places/details?${params}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as PlaceDetails;
  } catch {
    return null;
  }
}
