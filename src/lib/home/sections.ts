import type { SearchFilters } from "@/lib/search/filters";

/** Cards shown per homepage section (layout only; the server decides what exists). */
export const HOME_SECTION_SIZE = 4;

/** Where the homepage sections are centred. `default` means the configured fallback city. */
export type HomeLocation =
  | { source: "profile"; zip: string }
  | { source: "browser"; lat: number; lng: number }
  | { source: "default" };

export type HomeSectionId = "near" | "popular" | "bidding";

export function locationFilters(loc: HomeLocation): SearchFilters {
  if (loc.source === "profile") return { zip: loc.zip };
  if (loc.source === "browser") return { lat: loc.lat, lng: loc.lng };
  return {};
}

/** The search filters behind each section, and the "See all" link target. */
export function sectionFilters(id: HomeSectionId, loc: HomeLocation): SearchFilters {
  const where = locationFilters(loc);
  switch (id) {
    case "near":
      return { ...where, sort: "distance" };
    case "bidding":
      return { ...where, bidding: true };
    case "popular":
      return { ...where, sort: "popular" };
  }
}

/** Browser coordinates are rounded (about 100 m) before they leave the page. */
export const roundCoord = (n: number) => Math.round(n * 1000) / 1000;
