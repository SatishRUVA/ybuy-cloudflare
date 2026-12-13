"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { fetchSearch, fetchSearchOptions } from "@/lib/api/search";
import { toSearchString, type SearchFilters } from "@/lib/search/filters";
import { queryKeys } from "./keys";

export function useSearchOptions() {
  return useQuery({
    queryKey: queryKeys.searchOptions,
    queryFn: ({ signal }) => fetchSearchOptions(signal),
    staleTime: 5 * 60_000,
  });
}

/** Results for the URL's filters. The previous page stays on screen while the next one loads. */
export function useSearchResults(filters: SearchFilters, enabled = true) {
  const { view: _view, ...query } = filters;
  return useQuery({
    queryKey: queryKeys.search(toSearchString(query)),
    queryFn: ({ signal }) => fetchSearch(filters, signal),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    enabled,
  });
}
