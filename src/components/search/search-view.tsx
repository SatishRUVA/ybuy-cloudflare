"use client";

import Link from "next/link";
import { Heart, Search } from "lucide-react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageContainer } from "@/components/layout/page-container";
import { LocationPicker } from "@/components/location/location-picker";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useLocation } from "@/lib/location/location-context";
import { placeName } from "@/lib/location/places";
import { useLiveAuctionMap } from "@/lib/queries/use-auction";
import { useSearchOptions, useSearchResults } from "@/lib/queries/use-search";
import { useWishlist } from "@/lib/queries/use-wishlist";
import { rememberDistance } from "@/lib/search/distance-storage";
import {
  activeFilterCount,
  distanceOptions,
  parseFilters,
  SEARCH_SORT_OPTIONS,
  toSearchString,
  type SearchFilters,
  type SearchSort,
} from "@/lib/search/filters";
import { cn } from "@/lib/utils/cn";
import { ListingCard } from "./listing-card";
import { ResultsSkeleton } from "./results-skeleton";

// MapLibre is large: it is only downloaded when the map is first shown.
const SearchMap = dynamic(() => import("./search-map"), {
  ssr: false,
  loading: () => <Skeleton className="size-full" />,
});

/** Filters live in the URL: shareable, reloadable, and the back button behaves. */
function useUrlFilters() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const key = params.toString();
  const filters = useMemo(() => parseFilters(new URLSearchParams(key)), [key]);
  const apply = useCallback(
    (next: SearchFilters, mode: "push" | "replace" = "push") => {
      const qs = toSearchString(next);
      const href = qs ? `${pathname}?${qs}` : pathname;
      // Applying a filter is a step the Back button can undo; typing in the text box is not.
      if (mode === "replace") router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [router, pathname],
  );
  return { filters, apply };
}

/** Keep the search location and current view when clearing filters. */
function clearedFilters(f: SearchFilters): SearchFilters {
  const next: SearchFilters = {};
  if (f.view) next.view = f.view;
  if (f.zip) next.zip = f.zip;
  if (f.lat !== undefined && f.lng !== undefined) {
    next.lat = f.lat;
    next.lng = f.lng;
  }
  return next;
}

function Pagination({
  page,
  totalPages,
  onPage,
}: {
  page: number;
  totalPages: number;
  onPage: (p: number) => void;
}) {
  if (totalPages <= 1) return null;
  return (
    <nav aria-label="Pagination" className="mt-6 flex items-center justify-center gap-4">
      <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <p className="text-label-lg text-foreground" aria-live="polite">
        Page {page} of {totalPages}
      </p>
      <Button
        variant="secondary"
        size="sm"
        disabled={page >= totalPages}
        onClick={() => onPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}

export function SearchView() {
  const { filters, apply } = useUrlFilters();
  const location = useLocation();
  const hasUrlLocation = filters.zip !== undefined || filters.lat !== undefined || filters.lng !== undefined;
  const searchFilters = !hasUrlLocation && location.place && location.guess !== "default"
    ? { ...filters, zip: location.place.zip }
    : filters;
  const options = useSearchOptions();
  const results = useSearchResults(searchFilters, hasUrlLocation || location.ready);
  const wishlist = useWishlist();
  const live = useLiveAuctionMap(results.data?.results);
  const [queryText, setQueryText] = useState(filters.q ?? "");
  const [locationOpen, setLocationOpen] = useState(false);
  const showMap = filters.view === "map";
  const lastQuery = useRef(filters.q);
  const typingTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ filters, apply });
  latest.current = { filters, apply };

  // The results filter is the other place a distance can be chosen; keep the home badge in step.
  useEffect(() => {
    if (filters.dist !== undefined) rememberDistance(filters.dist);
  }, [filters.dist]);

  // Keep the text box in step when the URL changes elsewhere (reset, Back button), but never
  // overwrite what the person is typing with an older URL value.
  useEffect(() => {
    if (filters.q !== lastQuery.current) {
      lastQuery.current = filters.q;
      setQueryText(filters.q ?? "");
    }
  }, [filters.q]);
  useEffect(() => () => clearTimeout(typingTimer.current), []);

  function applyQuery(text: string, mode: "push" | "replace") {
    const q = text.trim() || undefined;
    lastQuery.current = q;
    const next = { ...latest.current.filters, q };
    delete next.page;
    latest.current.apply(next, mode);
  }

  const data = results.data;
  const pageSize = options.data?.pageSize ?? 12;
  const totalPages = data ? Math.max(Math.ceil(data.total / pageSize), 1) : 1;
  const center = {
    lat: filters.lat ?? options.data?.defaultCenter.lat ?? 41.2565,
    lng: filters.lng ?? options.data?.defaultCenter.lng ?? -95.9345,
  };
  const place =
    filters.lat !== undefined
      ? "your location"
      : filters.zip
        ? `ZIP ${filters.zip}`
        : location.place && location.guess !== "default"
          ? placeName(location.place)
          : (options.data?.defaultCenter.label ?? "you");

  function submitQuery(e: React.FormEvent) {
    e.preventDefault();
    clearTimeout(typingTimer.current);
    if ((filters.q ?? "") !== queryText.trim()) applyQuery(queryText, "push");
  }

  function setFilter(patch: Partial<SearchFilters>) {
    apply({ ...filters, ...patch, page: undefined });
  }
  const count = activeFilterCount({ ...filters, zip: undefined, lat: undefined, lng: undefined }) + (filters.q ? 1 : 0);
  const maxDollars = Math.ceil((options.data?.maxDailyRateCents ?? 0) / 100);
  const priceStep = maxDollars > 100 ? 5 : 1;
  const prices = [...new Set(Array.from({ length: Math.floor((maxDollars - 1) / priceStep) + 1 }, (_, i) => i * priceStep).concat(filters.max ?? []))]
    .filter((n) => n >= 0).sort((a, b) => a - b);
  const chip = "inline-flex min-h-11 items-center rounded-full border border-border bg-card px-4 text-label-md font-semibold hover:border-primary aria-pressed:border-primary aria-pressed:bg-selected";
  const select = "inline-flex min-h-11 items-center gap-1 rounded-full border border-border bg-card px-3 text-label-md";
  return (
    <PageContainer className="flex flex-col gap-5 py-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-headline-md text-foreground sm:text-display-sm">Rent from your neighbors</h1>
          <p className="text-body-md text-muted-foreground" role="status">
            <Dialog open={locationOpen} onOpenChange={setLocationOpen}>
              <DialogTrigger asChild>
                <button type="button" className="min-h-11 font-semibold text-primary underline underline-offset-2">{place}</button>
              </DialogTrigger>
              <DialogContent title="Change location">
                <LocationPicker onApplied={(selected) => {
                  setFilter({ zip: selected.zip, lat: undefined, lng: undefined });
                  setLocationOpen(false);
                }} />
              </DialogContent>
            </Dialog>
            {" · "}{data ? `${data.total} things nearby` : "Searching…"}
          </p>
        </div>
      <nav aria-label="Search shortcuts" className="flex flex-wrap items-center gap-2">
        <Button asChild variant="secondary" size="sm">
          <Link href="/wishlist">
            <Heart aria-hidden="true" />
            Saved ({wishlist.savedCount})
          </Link>
        </Button>
        <Button asChild variant="secondary" size="sm">
          <Link href="/requests">Requests</Link>
        </Button>
      </nav>
      </header>

      <div className="flex flex-col gap-2 sm:flex-row">
        <form role="search" onSubmit={submitQuery} className="flex min-w-0 flex-1 items-end gap-2">
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-label-md">Search</span>
          <Input
            type="search"
            name="q"
            aria-label="Search items"
            placeholder="Ladder, tent, camera…"
            value={queryText}
            onChange={(e) => {
              setQueryText(e.target.value);
              clearTimeout(typingTimer.current);
              const text = e.target.value;
              typingTimer.current = setTimeout(() => applyQuery(text, "replace"), 400);
            }}
            maxLength={100}
          />
          </label>
          <Button type="submit" size="md" aria-label="Search">
            <Search aria-hidden="true" />
            <span>Search</span>
          </Button>
        </form>
      </div>

      <div className="flex flex-wrap gap-2" aria-label="Categories">
        {options.data?.categories.map((category) => (
          <button key={category.slug} type="button" className={chip} aria-pressed={filters.cat === category.slug}
            onClick={() => setFilter({ cat: filters.cat === category.slug ? undefined : category.slug })}>{category.name}</button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2" aria-label="Filters">
        <button type="button" className={chip} aria-pressed={!!filters.delivery} onClick={() => setFilter({ delivery: !filters.delivery })}>Delivery</button>
        <button type="button" className={chip} aria-pressed={!!filters.bidding} onClick={() => setFilter({ bidding: !filters.bidding })}>Bidding only</button>
        <DateRangePicker start={filters.from ?? ""} end={filters.to ?? ""} showLength={false}
          onChange={(from, to) => setFilter({ from: from || undefined, to: to || undefined })}
          trigger={<button type="button" data-testid="date-range-value" className={chip}>{filters.from && filters.to ? `${filters.from} – ${filters.to}` : "Dates"}</button>} />
        <label className={select}>Max price{" "}
          <select className="max-w-full field-sizing-content" aria-label="Max price" value={filters.max ?? ""} disabled={!options.data} onChange={(e) => setFilter({ max: e.target.value ? Number(e.target.value) : undefined })}>
            <option value="">Any</option>{prices.map((p) => <option key={p} value={p}>${p}/day</option>)}
          </select>
        </label>
        <label className={select}>Distance{" "}
          <select className="max-w-full field-sizing-content" aria-label="Distance" value={String(filters.dist ?? options.data?.defaultRadiusMiles ?? "")} disabled={!options.data} onChange={(e) => setFilter({ dist: Number(e.target.value) })}>
            {options.data && distanceOptions(options.data.maxRadiusMiles).concat(filters.dist && !distanceOptions(options.data.maxRadiusMiles).some((o) => Number(o.value) === filters.dist) ? [{ value: String(filters.dist), label: `${filters.dist} miles` }] : []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className={select}>Sort{" "}
          <select className="max-w-full field-sizing-content" aria-label="Sort" value={filters.sort ?? "relevance"} onChange={(e) => setFilter({ sort: e.target.value as SearchSort })}>
            {SEARCH_SORT_OPTIONS.map((s) => <option key={s} value={s}>{s === "relevance" ? "Recommended" : s === "distance" ? "Nearest" : s === "price_asc" ? "Lowest price" : "Top rated"}</option>)}
            {filters.sort && !SEARCH_SORT_OPTIONS.includes(filters.sort) ? <option value={filters.sort}>{filters.sort.replace("_", " ")}</option> : null}
          </select>
        </label>
        {count > 0 ? <button type="button" className="min-h-11 text-label-md font-semibold text-primary" onClick={() => { clearTimeout(typingTimer.current); setQueryText(""); apply(clearedFilters(filters)); }}>Clear filters ({count})</button> : null}
        <div role="group" aria-label="View" className="ml-auto flex overflow-hidden rounded-lg border border-border max-sm:ml-0">
          <button type="button" aria-pressed={!showMap} onClick={() => setFilter({ view: undefined })} className="min-h-11 px-4 text-label-md font-semibold aria-pressed:bg-primary aria-pressed:text-primary-foreground">List</button>
          <button type="button" aria-pressed={showMap} onClick={() => setFilter({ view: "map" })} className="min-h-11 px-4 text-label-md font-semibold aria-pressed:bg-primary aria-pressed:text-primary-foreground">Map</button>
        </div>
      </div>

        <section aria-labelledby="results-heading" className="flex min-w-0 flex-1 flex-col gap-4">
          <h2 id="results-heading" className="sr-only">
            Results
          </h2>
            <div className="min-w-0 w-full">
              {results.isError && !data ? (
                <ErrorState
                  title="Couldn't load results"
                  onRetry={() => void results.refetch()}
                  retrying={results.isFetching}
                />
              ) : !data ? (
                <ResultsSkeleton />
              ) : data.results.length === 0 ? (
                <EmptyState
                  icon={Search}
                  title="Nothing matches yet"
                  description="Try another word, widen the distance or clear the filters. Or ask your neighbors for it."
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      <Button asChild>
                        <Link href="/requests?tab=mine">Post a request</Link>
                      </Button>
                    </div>
                  }
                />
              ) : showMap ? (
                <div className="w-full">
                  <SearchMap results={data.results} center={center} />
                </div>
              ) : (
                <div
                  className={cn(
                    "grid grid-cols-1 gap-4 transition-opacity sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4",
                    results.isPlaceholderData && "opacity-60",
                  )}
                  aria-busy={results.isPlaceholderData}
                >
                  {data.results.map((listing, i) => (
                    <ListingCard
                      key={listing.id}
                      listing={listing}
                      compact
                      priority={i < 2}
                      saved={wishlist.isSaved(listing.id)}
                      onToggleSaved={() => wishlist.toggleSaved(listing.id)}
                      auction={live.byListing.get(listing.id)}
                      clockOffsetMs={live.offsetMs}
                    />
                  ))}
                </div>
              )}
              {results.isError && data ? (
                <div className="mt-4">
                  <ErrorState
                    title="Couldn't refresh results"
                    onRetry={() => void results.refetch()}
                    retrying={results.isFetching}
                  />
                </div>
              ) : null}
              <Pagination
                page={filters.page ?? 1}
                totalPages={totalPages}
                onPage={(page) => {
                  apply({ ...filters, page });
                  window.scrollTo({ top: 0 });
                }}
              />
            </div>
        </section>
    </PageContainer>
  );
}
