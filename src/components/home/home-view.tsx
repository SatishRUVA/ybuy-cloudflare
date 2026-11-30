"use client";

import { LocateFixed } from "lucide-react";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
import type { HomeSectionId } from "@/lib/home/sections";
import { useHomeLocation } from "@/lib/queries/use-home";
import { useSearchOptions } from "@/lib/queries/use-search";
import type { SearchResponse } from "@/lib/search/service";
import { CategoryTiles } from "./category-tiles";
import { HomeHero } from "./home-hero";
import { HowItWorks, OwnerBand, TrustRow } from "./home-sections";
import { ListingSection } from "./listing-section";

export function HomeView({ initial }: { initial?: Partial<Record<HomeSectionId, SearchResponse>> }) {
  const options = useSearchOptions();
  const { location, ready, locating, denied, shareLocation } = useHomeLocation();
  const place =
    location.source === "browser"
      ? "your location"
      : location.source === "profile"
        ? `ZIP ${location.zip}`
        : (options.data?.defaultCenter.label ?? "your area");

  return (
    <div className="flex flex-col gap-12 pb-16 lg:gap-16">
      <HomeHero place={place} />

      <PageContainer>
        <CategoryTiles />
      </PageContainer>

      <PageContainer className="flex flex-col gap-12">
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-body-md text-muted-foreground" role="status">
            Showing rentals near {place}
          </p>
          {location.source !== "browser" ? (
            <Button variant="tonal" size="sm" onClick={shareLocation} loading={locating}>
              <LocateFixed aria-hidden="true" /> Use my location
            </Button>
          ) : null}
          {denied ? (
            <p role="alert" className="text-label-md text-destructive-foreground">
              Couldn&apos;t get your location. Check your browser&apos;s permission.
            </p>
          ) : null}
        </div>

        <ListingSection
          id="near"
          initial={initial?.near}
          title="Near you"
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
