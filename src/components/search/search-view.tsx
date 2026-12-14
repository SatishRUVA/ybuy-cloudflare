"use client";

import Link from "next/link";
import { Map as MapIcon, Search, SlidersHorizontal } from "lucide-react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageContainer } from "@/components/layout/page-container";
import { Button } from "@/components/ui/button";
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
  parseFilters,
  toSearchString,
  type SearchFilters,
} from "@/lib/search/filters";
import { cn } from "@/lib/utils/cn";
import { FiltersPanel } from "./filters-panel";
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

/** Sidebar filters apply as you go (debounced), staying in step with the URL. */
function DesktopFilters({
  filters,
  options,
  apply,
}: {
  filters: SearchFilters;
  options: ReturnType<typeof useSearchOptions>["data"];
  apply: (f: SearchFilters) => void;
}) {
  const urlKey = toSearchString(filters);
  const [draft, setDraft] = useState(filters);
  const committed = useRef(urlKey);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    if (urlKey !== committed.current) {
      committed.current = urlKey;
      setDraft(filters);
    }
  }, [urlKey, filters]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const change = (next: SearchFilters) => {
    setDraft(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      committed.current = toSearchString(next);
      apply(next);
    }, 300);
  };
  const reset = () => {
    clearTimeout(timer.current);
    const next = clearedFilters(filters);
    committed.current = toSearchString(next);
    setDraft(next);
    apply(next);
  };
  return <FiltersPanel value={draft} options={options} onChange={change} onReset={reset} />;
}

/** Everything but the free-text query, sort and view. */
function clearedFilters(f: SearchFilters): SearchFilters {
  const next: SearchFilters = {};
  if (f.q) next.q = f.q;
  if (f.sort) next.sort = f.sort;
  if (f.view) next.view = f.view;
  return next;
}

function MobileFilters({
  filters,
  options,
  apply,
}: {
  filters: SearchFilters;
  options: ReturnType<typeof useSearchOptions>["data"];
  apply: (f: SearchFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(filters);
  const count = activeFilterCount(filters);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setDraft(filters);
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="secondary" size="sm" className="lg:hidden">
          <SlidersHorizontal aria-hidden="true" />
          Filters{count > 0 ? ` (${count})` : ""}
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Filters"
        footer={
          <Button
            onClick={() => {
              apply(draft);
              setOpen(false);
            }}
          >
            Show results
          </Button>
        }
      >
        <FiltersPanel
          value={draft}
          options={options}
          onChange={setDraft}
          onReset={() => setDraft(clearedFilters(draft))}
        />
      </DialogContent>
    </Dialog>
  );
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

  return (
    <PageContainer className="flex flex-col gap-5 py-6">
      <h1 className="sr-only">Search rentals</h1>

      <div className="flex flex-col gap-2 sm:flex-row">
        <form role="search" onSubmit={submitQuery} className="flex min-w-0 flex-1 gap-2">
          <Input
            type="search"
            name="q"
            aria-label="Search items"
            placeholder="Search tools, tents, cameras…"
            value={queryText}
            onChange={(e) => {
              setQueryText(e.target.value);
              clearTimeout(typingTimer.current);
              const text = e.target.value;
              typingTimer.current = setTimeout(() => applyQuery(text, "replace"), 400);
            }}
            maxLength={100}
          />
          <Button type="submit" size="md" aria-label="Search">
            <Search aria-hidden="true" />
            <span className="hidden sm:inline">Search</span>
          </Button>
        </form>
        <nav aria-label="Search shortcuts" className="flex items-center gap-1">
          <Link
            href="/wishlist"
            className="inline-flex min-h-11 items-center rounded-md px-2 text-label-lg text-primary hover:underline"
          >
            Saved ({wishlist.savedCount})
          </Link>
          <Link
            href="/requests"
            className="inline-flex min-h-11 items-center rounded-md px-2 text-label-lg text-primary hover:underline"
          >
            Requests
          </Link>
        </nav>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <MobileFilters filters={filters} options={options.data} apply={apply} />
          <Button
            variant="secondary"
            size="sm"
            onClick={() => apply({ ...filters, view: showMap ? undefined : "map" })}
          >
            <MapIcon aria-hidden="true" />
            {showMap ? "Hide map" : "Show map"}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-6 lg:flex-row lg:items-start">
        <aside
          aria-label="Filters"
          className="hidden w-72 shrink-0 rounded-lg border border-border bg-card p-5 lg:block"
        >
          <DesktopFilters filters={filters} options={options.data} apply={apply} />
        </aside>

        <section aria-labelledby="results-heading" className="flex min-w-0 flex-1 flex-col gap-4">
          <h2 id="results-heading" className="sr-only">
            Results
          </h2>
          <p className="text-body-lg text-muted-foreground" role="status">
            {data
              ? `${data.total} ${data.total === 1 ? "rental" : "rentals"} near ${place}`
              : "Searching…"}
          </p>

          <div
            className={cn("flex flex-col gap-4", showMap && "xl:flex-row-reverse xl:items-start")}
          >
            {showMap ? (
              <div className="h-96 w-full overflow-hidden rounded-lg border border-border xl:sticky xl:top-24 xl:h-144 xl:flex-1">
                <SearchMap results={data?.results ?? []} center={center} />
              </div>
            ) : null}

            <div className={cn("min-w-0", showMap ? "xl:w-1/2" : "w-full")}>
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
                  title="No items match"
                  description="Try wider dates or distance."
                  action={
                    <div className="flex flex-wrap justify-center gap-2">
                      {activeFilterCount(filters) > 0 ? (
                        <Button variant="secondary" onClick={() => apply(clearedFilters(filters))}>
                          Clear filters
                        </Button>
                      ) : null}
                      <Button asChild variant="tonal">
                        <Link href="/requests?tab=mine">Post a request</Link>
                      </Button>
                    </div>
                  }
                />
              ) : (
                <div
                  className={cn(
                    "grid grid-cols-1 gap-4 transition-opacity sm:grid-cols-2",
                    showMap ? "xl:grid-cols-1" : "xl:grid-cols-3",
                    results.isPlaceholderData && "opacity-60",
                  )}
                  aria-busy={results.isPlaceholderData}
                >
                  {data.results.map((listing, i) => (
                    <ListingCard
                      key={listing.id}
                      listing={listing}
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
          </div>
        </section>
      </div>
    </PageContainer>
  );
}
