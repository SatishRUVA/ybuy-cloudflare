"use client";

import { useEffect, useState } from "react";
import { formatMiles, milesBetween } from "@/lib/location/distance";
import { useLocation } from "@/lib/location/location-context";

/**
 * Distance from the viewer's search area (its ZIP centroid) to the listing's approximate location.
 * Rendered on the client so the listing page stays cached; hidden until both points are known.
 */
export function ListingDistance({ lat, lng }: { lat: number | null; lng: number | null }) {
  const { place } = useLocation();
  const zip = place?.zip ?? null;
  const [miles, setMiles] = useState<number | null>(null);

  useEffect(() => {
    if (!zip || lat === null || lng === null) return;
    const controller = new AbortController();
    fetch(`/api/search/zip?zip=${zip}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((c: { lat?: unknown; lng?: unknown } | null) => {
        if (c && typeof c.lat === "number" && typeof c.lng === "number") {
          setMiles(milesBetween({ lat: c.lat, lng: c.lng }, { lat, lng }));
        } else setMiles(null);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [zip, lat, lng]);

  if (miles === null || !zip) return null;
  return <span data-testid="listing-distance">· {formatMiles(miles)} from {place?.city ?? zip}</span>;
}
