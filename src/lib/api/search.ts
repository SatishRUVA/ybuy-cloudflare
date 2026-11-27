import {
  SearchOptionsSchema,
  SearchResponseSchema,
  type SearchOptions,
  type SearchResponse,
} from "@/lib/search/service";
import { toSearchString, type SearchFilters } from "@/lib/search/filters";

export class SearchRequestError extends Error {
  constructor(public readonly status: number) {
    super(`search failed (${status})`);
    this.name = "SearchRequestError";
  }
}

/** Results for the current filters, from the server endpoint. Sort/page/view are part of the key. */
export async function fetchSearch(
  filters: SearchFilters,
  signal?: AbortSignal,
): Promise<SearchResponse> {
  // `view` only changes the layout, never the results.
  const { view: _view, ...query } = filters;
  const res = await fetch(`/api/search?${toSearchString(query)}`, { signal });
  if (!res.ok) throw new SearchRequestError(res.status);
  return SearchResponseSchema.parse(await res.json());
}

export async function fetchSearchOptions(signal?: AbortSignal): Promise<SearchOptions> {
  const res = await fetch("/api/search/options", { signal });
  if (!res.ok) throw new SearchRequestError(res.status);
  return SearchOptionsSchema.parse(await res.json());
}

/** True if the ZIP is known, false if not. Throws on any other failure. */
export async function zipExists(zip: string): Promise<boolean> {
  const res = await fetch(`/api/search/zip?zip=${encodeURIComponent(zip)}`);
  if (res.status === 404) return false;
  if (!res.ok) throw new SearchRequestError(res.status);
  return true;
}
