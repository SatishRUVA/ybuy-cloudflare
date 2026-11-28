"use client";

import { useQuery } from "@tanstack/react-query";
import type { DayRange } from "@/lib/dates/range";
import { queryKeys } from "./keys";

export async function fetchAvailability(
  listingId: string,
  quantity: number,
  signal?: AbortSignal,
): Promise<DayRange[]> {
  const res = await fetch(`/api/listings/${listingId}/availability?qty=${quantity}`, { signal });
  if (!res.ok) throw new Error(`Availability failed (${res.status})`);
  const body = (await res.json()) as { unavailableRanges: DayRange[] };
  return body.unavailableRanges;
}

/**
 * Unavailable days for `quantity` units (booked, held, auction-reserved or owner-blocked), from
 * the server. A new quantity is a new query, so the calendar re-checks; callers refetch when the
 * calendar opens. Returns undefined data until loaded, so callers fall back to what they have.
 */
export function useAvailability(listingId: string, quantity: number | null) {
  return useQuery({
    queryKey: queryKeys.availability(listingId, quantity ?? 1),
    queryFn: ({ signal }) => fetchAvailability(listingId, quantity ?? 1, signal),
    enabled: quantity !== null,
    staleTime: 0,
    retry: 1,
  });
}
