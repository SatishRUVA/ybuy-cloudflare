"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchSearch } from "@/lib/api/search";
import {
  roundCoord,
  sectionFilters,
  type HomeLocation,
  type HomeSectionId,
} from "@/lib/home/sections";
import { hasPromptedCookie, setPromptedCookie, useLocation } from "@/lib/location/location-context";
import { toSearchString } from "@/lib/search/filters";
import type { SearchResponse } from "@/lib/search/service";
import { queryKeys } from "./keys";
import { useViewer } from "./use-viewer";

const GEO_OPTIONS: PositionOptions = { timeout: 8000, maximumAge: 300_000 };

/**
 * Location for the homepage sections: a browser fix from this visit, else the place in
 * <LocationProvider> (saved, IP guess or default market). Only a denied browser request (code 1)
 * opens the "Where should we look?" popup, once per browser, for signed-out visitors without a
 * saved place, after the fallback results have loaded.
 */
export function useHomeLocation() {
  const queryClient = useQueryClient();
  const viewer = useViewer();
  const ctx = useLocation();
  const [browser, setBrowser] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [askOpen, setAskOpen] = useState(false);
  const { recordGps } = ctx;

  const location = useMemo<HomeLocation>(() => {
    if (browser) return { source: "browser", ...browser };
    // The configured default market keeps `default` so the server-rendered results apply.
    if (ctx.place && ctx.guess !== "default") return { source: "profile", zip: ctx.place.zip };
    return { source: "default" };
  }, [browser, ctx.place, ctx.guess]);

  // A place picked after the browser fix replaces it.
  const lastZip = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!ctx.ready) return;
    const zip = ctx.place?.zip ?? null;
    if (lastZip.current !== undefined && lastZip.current !== zip) setBrowser(null);
    lastZip.current = zip;
  }, [ctx.ready, ctx.place?.zip]);

  const onFix = useCallback(
    (pos: GeolocationPosition) => {
      const fix = { lat: roundCoord(pos.coords.latitude), lng: roundCoord(pos.coords.longitude) };
      setBrowser(fix);
      setLocating(false);
      recordGps(fix.lat, fix.lng);
    },
    [recordGps],
  );

  // Ask once on load; only an explicit denial may offer the popup.
  useEffect(() => {
    if (!navigator.geolocation) return;
    let active = true;
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (active) onFix(pos);
      },
      (err) => {
        if (!active) return;
        setLocating(false);
        if (err.code === 1) setDeclined(true);
      },
      GEO_OPTIONS,
    );
    return () => {
      active = false;
    };
  }, [onFix]);

  const signedOut = viewer.isFetched && viewer.data?.status !== "signed-in";
  const shouldAsk = declined && ctx.ready && !ctx.saved && signedOut;
  useEffect(() => {
    if (!shouldAsk || hasPromptedCookie()) return;
    let active = true;
    // Load the fallback results first so they are visible behind the popup.
    const filters = sectionFilters("near", location);
    void queryClient
      .prefetchQuery({
        queryKey: queryKeys.search(toSearchString(filters)),
        queryFn: ({ signal }) => fetchSearch(filters, signal),
        staleTime: 30_000,
      })
      .finally(() => {
        if (!active || hasPromptedCookie()) return;
        setPromptedCookie();
        setAskOpen(true);
      });
    return () => {
      active = false;
    };
    // `location` is the fallback while `shouldAsk` holds; re-running on it would re-prefetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldAsk, queryClient]);

  return {
    location,
    ready: ctx.ready,
    locating,
    askOpen,
    setAskOpen,
  };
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
