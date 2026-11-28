"use client";

import { LocateFixed } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PageContainer } from "@/components/layout/page-container";
import { Skeleton } from "@/components/ui/skeleton";
import type { HomeSectionId } from "@/lib/home/sections";
import { useHomeLocation } from "@/lib/queries/use-home";
import type { SearchResponse } from "@/lib/search/service";
import { useSearchOptions } from "@/lib/queries/use-search";
import { HeroSearch } from "./hero-search";
import { ListingSection } from "./listing-section";

function CategoryChips() {
  const options = useSearchOptions();
  if (options.isError) return null;
  return (
    <nav aria-label="Browse by category">
      <ul className="flex flex-wrap gap-2" data-testid="category-chips">
        {options.data
          ? options.data.categories.map((c) => (
              <li key={c.slug}>
                <Button asChild variant="secondary" size="sm">
                  <Link href={`/search?cat=${encodeURIComponent(c.slug)}`}>{c.name}</Link>
                </Button>
              </li>
            ))
          : Array.from({ length: 6 }, (_, i) => (
              <li key={i}>
                <Skeleton className="h-11 w-24 rounded-md" />
              </li>
            ))}
      </ul>
    </nav>
  );
}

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
    <PageContainer className="flex flex-col gap-10 py-6 lg:py-10">
      <section aria-labelledby="home-hero-heading" className="flex flex-col gap-5">
        <div className="max-w-2xl">
          <h1 id="home-hero-heading" className="text-display-sm text-foreground">
            Rent almost anything from your neighbours
          </h1>
          <p className="mt-2 text-body-lg text-muted-foreground">
            Find tools, gear and party supplies nearby, for a day or a week.
          </p>
        </div>
        <HeroSearch />
        <CategoryChips />
      </section>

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
  );
}
