"use client";

import { PackageSearch } from "lucide-react";
import Link from "next/link";
import { ListingCard } from "@/components/search/listing-card";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Skeleton } from "@/components/ui/skeleton";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { HOME_SECTION_SIZE } from "@/lib/home/sections";
import { useLiveAuctionMap } from "@/lib/queries/use-auction";
import { useHomeSection } from "@/lib/queries/use-home";
import { useWishlist } from "@/lib/queries/use-wishlist";
import { toSearchString, type SearchFilters } from "@/lib/search/filters";
import type { HomeLocation, HomeSectionId } from "@/lib/home/sections";
import type { SearchResponse } from "@/lib/search/service";
import { sectionFilters } from "@/lib/home/sections";
import { formatDailyRate } from "@/lib/search/format";

/** One homepage row backed by a real search query, with its own loading, empty and error states. */
export function ListingSection({
  id,
  title,
  description,
  location,
  ready,
  emptyText,
  note,
  initial,
  compact = false,
}: {
  id: HomeSectionId;
  title: string;
  description?: string;
  location: HomeLocation;
  ready: boolean;
  emptyText: string;
  note?: string;
  /** Server-rendered results for the default location. */
  initial?: SearchResponse | undefined;
  compact?: boolean;
}) {
  const query = useHomeSection(id, location, ready, initial);
  const wishlist = useWishlist();
  const live = useLiveAuctionMap(query.data?.results.slice(0, HOME_SECTION_SIZE));
  const filters: SearchFilters = sectionFilters(id, location);
  const qs = toSearchString(filters);
  const headingId = `home-${id}-heading`;
  const data = query.data;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 id={headingId} className="text-headline-lg text-foreground">
            {title}
          </h2>
          {description ? (
            <p className="text-body-md text-muted-foreground">{description}</p>
          ) : null}
          {note ? <p className="text-label-md text-muted-foreground">{note}</p> : null}
        </div>
        <Button asChild variant="link" size="sm">
          <Link className="min-h-11 min-w-11" href={qs ? `/search?${qs}` : "/search"}>
            See all<span className="sr-only"> {title}</span>
          </Link>
        </Button>
      </div>

      {query.isError ? (
        <ErrorState
          title={`Couldn't load ${title.toLowerCase()}`}
          onRetry={() => void query.refetch()}
          retrying={query.isFetching}
        />
      ) : !data ? (
        <div
          data-testid={`home-${id}-skeleton`}
          role="status"
          aria-busy="true"
          aria-label={`Loading ${title.toLowerCase()}`}
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          {Array.from({ length: HOME_SECTION_SIZE }, (_, i) => (
            <div key={i} className="overflow-hidden rounded-lg border border-border bg-card">
              <Skeleton className="aspect-4/3 w-full rounded-none" />
              <div className="flex flex-col gap-2 p-4">
                <Skeleton className="h-5 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      ) : data.results.length === 0 ? (
        <EmptyState
          icon={PackageSearch}
          title={emptyText}
          description="Check back soon, or widen your search."
          action={
            <Button asChild variant="secondary">
              <Link href="/search">Browse all rentals</Link>
            </Button>
          }
        />
      ) : (
        <ul className={compact ? "grid grid-cols-2 gap-4 lg:grid-cols-4" : "grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"}>
          {data.results.slice(0, HOME_SECTION_SIZE).map((listing) => (
            <li key={listing.id} className="flex">
              {compact ? (
                <article className="relative w-full overflow-hidden rounded-xl border border-border bg-card shadow-card">
                  <div className="relative aspect-4/3 bg-surface-high">
                    <ImageWithFallback src={listing.photoPath} alt="" fill sizes="(min-width: 64rem) 25vw, 50vw" className="object-cover" />
                  </div>
                  <div className="flex items-start justify-between gap-2 p-3">
                    <div className="min-w-0">
                      <h3 className="line-clamp-2 text-title-md text-foreground">
                        <Link href={`/listings/${listing.id}`} className="after:absolute after:inset-0">{listing.title}</Link>
                      </h3>
                      {listing.area ? <p className="truncate text-label-sm text-muted-foreground">{listing.area}</p> : null}
                    </div>
                    <p className="shrink-0 text-label-md text-foreground">{formatDailyRate(listing.dailyRateCents)}</p>
                  </div>
                </article>
              ) : <div className="flex w-full flex-col">
                <ListingCard
                  listing={listing}
                  saved={wishlist.isSaved(listing.id)}
                  onToggleSaved={() => wishlist.toggleSaved(listing.id)}
                  auction={live.byListing.get(listing.id)}
                  clockOffsetMs={live.offsetMs}
                />
              </div>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
