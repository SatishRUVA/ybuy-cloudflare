"use client";

import { useEffect, useState } from "react";
import { PageContainer } from "@/components/layout/page-container";
import type { HomeSectionId } from "@/lib/home/sections";
import { useLocation } from "@/lib/location/location-context";
import { placeName } from "@/lib/location/places";
import { useHomeLocation } from "@/lib/queries/use-home";
import { useSearchOptions } from "@/lib/queries/use-search";
import { storedDistance } from "@/lib/search/distance-storage";
import type { SearchResponse } from "@/lib/search/service";
import { CategoryTiles } from "./category-tiles";
import { HomeHero } from "./home-hero";
import { LocationPrompt } from "./location-prompt";
import { HowItWorks, OwnerBand, TrustRow } from "./home-sections";
import { ListingSection } from "./listing-section";

/** Radius used until the visitor picks a different distance. */
const DEFAULT_RADIUS_MILES = 5;

export function HomeView({ initial }: { initial?: Partial<Record<HomeSectionId, SearchResponse>> }) {
  const { location, ready, locating, askOpen, setAskOpen } = useHomeLocation();
  const { place, saved } = useLocation();
  useEffect(() => {
    if (saved && place) document.title = `Rentals near ${placeName(place)} · YBuy`;
  }, [saved, place]);
  const options = useSearchOptions();
  const [radiusMiles, setRadiusMiles] = useState(DEFAULT_RADIUS_MILES);
  // Read after mount: sessionStorage isn't available during SSR, and a different first render
  // would cause a hydration mismatch in the badge.
  useEffect(() => {
    const stored = storedDistance();
    if (stored !== undefined) setRadiusMiles(stored);
  }, []);
  // The maximum radius is the "Any distance" choice, so name it instead of printing the cap.
  const radius =
    radiusMiles === options.data?.maxRadiusMiles ? "Any distance" : `${radiusMiles} mi`;
  // Browser location, pending, or the neutral fallback; no city or ZIP is ever named.
  const badge = locating
    ? "Locating…"
    : location.source === "browser"
      ? `Nearby · ${radius}`
      : `Near you · ${radius}`;

  return (
    <div className="flex flex-col gap-12 pb-16 lg:gap-16">
      <HomeHero
        badge={badge}
        location={location}
        radiusMiles={radiusMiles}
        onRadiusChange={setRadiusMiles}
      />
      <LocationPrompt open={askOpen} onClose={() => setAskOpen(false)} />

      <PageContainer>
        <CategoryTiles />
      </PageContainer>

      <PageContainer className="flex flex-col gap-12">

        <ListingSection
          id="near"
          initial={initial?.near}
          title={saved && place && location.source !== "browser" ? `Rentals near ${placeName(place)}` : "Near you"}
          location={location}
          ready={ready}
          emptyText="Nothing nearby yet"
        />
        <ListingSection
          id="popular"
          initial={initial?.popular}
          title="Popular"
          description="Most booked, saved and reviewed near you"
          location={location}
          ready={ready}
          emptyText="No popular rentals yet"
        />
        <ListingSection
          id="bidding"
          initial={initial?.bidding}
          title="Live bidding"
          description="Rentals open to bids"
          location={location}
          ready={ready}
          emptyText="No live bidding right now"
        />
      </PageContainer>

      <PageContainer>
        <HowItWorks />
      </PageContainer>

      <PageContainer>
        <OwnerBand />
      </PageContainer>

      <PageContainer>
        <TrustRow />
      </PageContainer>
    </div>
  );
}
