"use client";

import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { getMyProfile } from "@/lib/api/profile";
import { fetchSearch } from "@/lib/api/search";
import {
  roundCoord,
  sectionFilters,
  type HomeLocation,
  type HomeSectionId,
} from "@/lib/home/sections";
import { toSearchString } from "@/lib/search/filters";
import type { SearchResponse } from "@/lib/search/service";
import { queryKeys } from "./keys";
import { useViewer } from "./use-viewer";

/**
 * Location for the homepage sections: a location the visitor shared in this session, else the ZIP
 * on their profile, else the configured default city (applied by the server).
 */
export function useHomeLocation() {
  const viewer = useViewer();
  const signedIn = viewer.data?.status === "signed-in";
  const profile = useQuery({
    queryKey: queryKeys.myProfile,
    queryFn: getMyProfile,
    enabled: signedIn,
    retry: false,
  });
  const [browser, setBrowser] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [denied, setDenied] = useState(false);

  const location = useMemo<HomeLocation>(() => {
    if (browser) return { source: "browser", ...browser };
    const zip = profile.data?.postalCode;
    if (zip && /^\d{5}$/.test(zip)) return { source: "profile", zip };
    return { source: "default" };
  }, [browser, profile.data?.postalCode]);

  /** Asks the browser for permission; only ever called from a button press. */
  const shareLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setDenied(true);
      return;
    }
    setLocating(true);
    setDenied(false);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setBrowser({ lat: roundCoord(pos.coords.latitude), lng: roundCoord(pos.coords.longitude) });
        setLocating(false);
      },
      () => {
        setDenied(true);
        setLocating(false);
      },
      { timeout: 8000, maximumAge: 300_000 },
    );
  }, []);

  // Wait for a signed-in visitor's profile so the sections don't load twice.
  const ready = viewer.isFetched && (!signedIn || profile.isFetched);
  return { location, ready, locating, denied, shareLocation };
}

/**
 * `initial` is the server-rendered first page for the default location (see app/(site)/page.tsx).
 * It only applies to that location; a profile ZIP or shared location loads its own results.
 */
export function useHomeSection(
  id: HomeSectionId,
  location: HomeLocation,
  enabled: boolean,
  initial?: SearchResponse,
) {
  const filters = sectionFilters(id, location);
  return useQuery({
    queryKey: queryKeys.search(toSearchString(filters)),
    queryFn: ({ signal }) => fetchSearch(filters, signal),
    staleTime: 30_000,
    enabled,
    ...(initial && location.source === "default"
      ? { initialData: initial, initialDataUpdatedAt: () => Date.now() }
      : {}),
  });
}
