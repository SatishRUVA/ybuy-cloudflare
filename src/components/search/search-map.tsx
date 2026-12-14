"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import Link from "next/link";
import { X } from "lucide-react";
import { LngLatBounds, Map as MapLibreMap, NavigationControl, setWorkerUrl } from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { publicEnv } from "@/lib/env";
import { formatDailyRate } from "@/lib/search/format";
import type { SearchResult } from "@/lib/search/service";

// Copied from node_modules by scripts/copy-maplibre-worker.mjs.
setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

const DEFAULT_STYLE = "https://tiles.openfreemap.org/styles/liberty";
const AREA_RADIUS_METERS = 800;
const SOURCE = "areas";
type MapListingPreview = { id: string; title: string; price: string; area: string };

/** A 24-sided polygon around a point: the map shows a neighbourhood-sized area, not a pin. */
function areaPolygon(lat: number, lng: number): [number, number][] {
  const points: [number, number][] = [];
  const dLat = AREA_RADIUS_METERS / 111_320;
  const dLng = AREA_RADIUS_METERS / (111_320 * Math.cos((lat * Math.PI) / 180));
  for (let i = 0; i <= 24; i++) {
    const a = (i / 24) * 2 * Math.PI;
    points.push([lng + dLng * Math.cos(a), lat + dLat * Math.sin(a)]);
  }
  return points;
}

const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/**
 * Map of the current page of results (MapLibre + OpenFreeMap). Loaded lazily, only when the map is
 * shown. Each listing is an approximate area built from its rounded public location; exact
 * addresses never reach the browser.
 */
export default function SearchMap({
  results,
  center,
}: {
  results: SearchResult[];
  center: { lat: number; lng: number };
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<MapListingPreview | null>(null);

  useEffect(() => {
    if (!container.current) return;
    let map: MapLibreMap;
    try {
      map = new MapLibreMap({
        container: container.current,
        style: publicEnv.NEXT_PUBLIC_MAP_STYLE_URL ?? DEFAULT_STYLE,
        center: [center.lng, center.lat],
        zoom: 10,
        attributionControl: { compact: true },
      });
    } catch {
      setFailed(true);
      return;
    }
    map.addControl(new NavigationControl({ showCompass: false }), "top-right");
    map.on("error", (e) => console.warn("[map]", e.error?.message));
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // The map is created once; data and the view update in the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const located = results.filter((r) => r.lat !== null && r.lng !== null);
    const data = {
      type: "FeatureCollection" as const,
      features: located.map((r) => ({
        type: "Feature" as const,
        properties: {
          id: r.id,
          title: r.title,
          price: formatDailyRate(r.dailyRateCents),
          area: r.area ?? "",
        },
        geometry: {
          type: "Polygon" as const,
          coordinates: [areaPolygon(r.lat as number, r.lng as number)],
        },
      })),
    };

    const apply = () => {
      const source = map.getSource(SOURCE);
      if (source && "setData" in source) {
        (source as unknown as { setData: (d: typeof data) => void }).setData(data);
      } else {
        const color = token("--color-primary") || "currentColor";
        map.addSource(SOURCE, { type: "geojson", data });
        map.addLayer({
          id: "areas-fill",
          type: "fill",
          source: SOURCE,
          paint: { "fill-color": color, "fill-opacity": 0.28 },
        });
        map.addLayer({
          id: "areas-line",
          type: "line",
          source: SOURCE,
          paint: { "line-color": color, "line-width": 2 },
        });
        map.on("click", "areas-fill", (e) => {
          const properties = e.features?.[0]?.properties as
            | { id?: unknown; title?: unknown; price?: unknown; area?: unknown }
            | undefined;
          if (
            typeof properties?.id !== "string" ||
            typeof properties.title !== "string" ||
            typeof properties.price !== "string"
          )
            return;
          setSelected({
            id: properties.id,
            title: properties.title,
            price: properties.price,
            area: typeof properties.area === "string" ? properties.area : "",
          });
        });
        map.on("mouseenter", "areas-fill", () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", "areas-fill", () => (map.getCanvas().style.cursor = ""));
      }
      if (located.length > 0) {
        const bounds = new LngLatBounds();
        for (const r of located) bounds.extend([r.lng as number, r.lat as number]);
        map.fitBounds(bounds, { padding: 56, maxZoom: 12, duration: 0 });
      } else {
        map.jumpTo({ center: [center.lng, center.lat], zoom: 10 });
      }
    };

    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [results, center.lat, center.lng]);

  useEffect(() => {
    if (selected && !results.some((result) => result.id === selected.id)) setSelected(null);
  }, [results, selected]);

  if (failed) {
    return (
      <div
        role="status"
        className="flex h-full items-center justify-center rounded-lg bg-surface-high p-6 text-center text-body-md text-muted-foreground"
      >
        The map isn&apos;t available on this device. Results are still listed.
      </div>
    );
  }
  return (
    <div className="relative size-full">
      <div
        ref={container}
        data-testid="search-map"
        role="region"
        aria-label="Map of approximate listing areas"
        className="size-full overflow-hidden rounded-lg"
      />
      {selected ? (
        <section
          aria-label="Selected listing preview"
          data-testid="map-pin-preview"
          className="absolute inset-x-3 bottom-3 z-10 flex items-center justify-between gap-3 rounded-lg border border-border bg-card p-3 shadow-raised"
        >
          <div className="min-w-0">
            <h3 className="truncate text-title-md text-foreground">{selected.title}</h3>
            <p className="truncate text-body-md text-muted-foreground">
              {selected.price}
              {selected.area ? ` · near ${selected.area}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button asChild size="sm">
              <Link href={`/listings/${selected.id}`}>View</Link>
            </Button>
            <button
              type="button"
              aria-label="Close listing preview"
              className="inline-flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-low focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() => setSelected(null)}
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
