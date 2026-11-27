"use client";

import { useQuery } from "@tanstack/react-query";
import type { Badges } from "@/lib/dashboard/schema";
import { queryKeys } from "./keys";

async function fetchBadges(signal?: AbortSignal): Promise<Badges> {
  const res = await fetch("/api/me/badges", { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`badges ${res.status}`);
  return (await res.json()) as Badges;
}

/** Counts for the Renting / Owning switch. Silent on failure: the switch just shows no badge. */
export function useDashboardBadges(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.dashboardBadges,
    queryFn: ({ signal }) => fetchBadges(signal),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}
