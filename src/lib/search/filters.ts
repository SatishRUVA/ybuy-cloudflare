import { z } from "zod";

/**
 * Search filters as they appear in the URL (shareable, reloadable). Shared by the page and the
 * server endpoint. Prices are whole dollars in the URL and cents on the wire.
 *
 *   q, lat, lng, from, to, min, max, dist, cat, delivery, bidding, sort, page, view
 */
export const SORTS = [
  "relevance",
  "price_asc",
  "price_desc",
  "distance",
  "newest",
  "popular",
  "rating",
] as const;
export type SearchSort = (typeof SORTS)[number];
export const SEARCH_SORT_OPTIONS: readonly SearchSort[] = [
  "relevance",
  "distance",
  "price_asc",
  "rating",
];

/** Radii offered in the UI. The server still enforces its configured maximum. */
export const DISTANCE_CHOICES = [5, 10, 25, 50] as const;

/**
 * Distance selector options. "Any distance" is the configured maximum radius, so the UI never
 * hard-codes a business limit that the server might disagree with.
 */
export function distanceOptions(maxRadiusMiles?: number) {
  const options = DISTANCE_CHOICES.filter(
    (m) => maxRadiusMiles === undefined || m < maxRadiusMiles,
  ).map((m) => ({ value: String(m), label: `Within ${m} miles` }));
  if (maxRadiusMiles !== undefined)
    options.push({ value: String(maxRadiusMiles), label: "Any distance" });
  return options;
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const intParam = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

const shape = {
  q: z.string().trim().min(1).max(100),
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  zip: z.string().regex(/^\d{5}$/),
  from: isoDate,
  to: isoDate,
  min: intParam(0, 100_000),
  max: intParam(0, 100_000),
  dist: z.coerce.number().min(0.1).max(1000),
  cat: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .max(60),
  delivery: z.boolean(),
  bidding: z.boolean(),
  sort: z.enum(SORTS),
  page: intParam(1, 500),
  view: z.enum(["list", "map"]),
};

export type SearchFilters = { [K in keyof typeof shape]?: z.infer<(typeof shape)[K]> };

const KEYS = Object.keys(shape) as (keyof typeof shape)[];
const FLAGS: readonly string[] = ["delivery", "bidding"];

function rawFrom(params: URLSearchParams): Record<string, unknown> {
  const raw: Record<string, unknown> = {};
  for (const key of KEYS) {
    const value = params.get(key);
    if (value === null || value === "") continue;
    raw[key] = FLAGS.includes(key) ? value === "1" || value === "true" : value;
  }
  return raw;
}

function crossChecks(f: SearchFilters): SearchFilters {
  const out = { ...f };
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) delete out.min;
  // Dates only work as a pair, and the end can't precede the start.
  if (!out.from || !out.to || out.to < out.from) {
    delete out.from;
    delete out.to;
  }
  // A location needs both coordinates.
  if (out.lat === undefined || out.lng === undefined) {
    delete out.lat;
    delete out.lng;
  }
  // A browser location wins over a ZIP.
  if (out.lat !== undefined) delete out.zip;
  if (!out.delivery) delete out.delivery;
  if (!out.bidding) delete out.bidding;
  return out;
}

/** Lenient: used for the page URL. Bad values are dropped rather than breaking the page. */
export function parseFilters(params: URLSearchParams): SearchFilters {
  const raw = rawFrom(params);
  const clean: Record<string, unknown> = {};
  for (const key of KEYS) {
    if (!(key in raw)) continue;
    const parsed = shape[key].safeParse(raw[key]);
    if (parsed.success) clean[key] = parsed.data;
  }
  return crossChecks(clean as SearchFilters);
}

export type StrictResult = { ok: true; filters: SearchFilters } | { ok: false; issues: string[] };

/** Strict: used by the endpoint. Any invalid value is a 400. */
export function parseFiltersStrict(params: URLSearchParams): StrictResult {
  const raw = rawFrom(params);
  const issues: string[] = [];
  const clean: Record<string, unknown> = {};
  for (const key of KEYS) {
    if (!(key in raw)) continue;
    const parsed = shape[key].safeParse(raw[key]);
    if (parsed.success) clean[key] = parsed.data;
    else issues.push(`${key}: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  const f = clean as SearchFilters;
  if ((f.from === undefined) !== (f.to === undefined))
    issues.push("from and to must be given together");
  if (f.from && f.to && f.to < f.from) issues.push("to must not be before from");
  if ((f.lat === undefined) !== (f.lng === undefined))
    issues.push("lat and lng must be given together");
  if (f.min !== undefined && f.max !== undefined && f.min > f.max)
    issues.push("min must not exceed max");
  return issues.length ? { ok: false, issues } : { ok: true, filters: f };
}

/** Query string for a set of filters, omitting empty values and defaults. Stable key order. */
export function toSearchString(filters: SearchFilters): string {
  const params = new URLSearchParams();
  for (const key of KEYS) {
    const value = filters[key];
    if (value === undefined || value === false || value === "") continue;
    if (key === "page" && value === 1) continue;
    if (key === "sort" && value === "relevance") continue;
    if (key === "view" && value === "list") continue;
    params.set(key, value === true ? "1" : String(value));
  }
  return params.toString();
}

/** Active filters (shown on the mobile Filters button). Sort, page, view and text don't count. */
export function activeFilterCount(f: SearchFilters): number {
  return [
    f.from && f.to,
    f.min !== undefined || f.max !== undefined,
    f.dist !== undefined,
    f.cat,
    f.delivery,
    f.bidding,
    f.lat !== undefined || f.zip,
  ].filter(Boolean).length;
}
