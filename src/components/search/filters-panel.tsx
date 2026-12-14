"use client";

import { LocateFixed, X } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";
import { LocationPicker } from "@/components/location/location-picker";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { Select } from "@/components/ui/select";
import { SwitchField } from "@/components/ui/switch";
import {
  distanceOptions,
  SEARCH_SORT_OPTIONS,
  type SearchFilters,
  type SearchSort,
} from "@/lib/search/filters";
import type { SearchOptions } from "@/lib/search/service";
import { cn } from "@/lib/utils/cn";

/**
 * The filter controls, shared by the desktop sidebar (applies as you go) and the mobile bottom
 * sheet (applies on "Show results"). Fully controlled: the parent owns the value.
 */
export function FiltersPanel({
  value,
  options,
  onChange,
  onReset,
}: {
  value: SearchFilters;
  options: SearchOptions | undefined;
  onChange: (next: SearchFilters) => void;
  onReset: () => void;
}) {
  const uid = useId();
  const set = (patch: Partial<SearchFilters>) => {
    const next: SearchFilters = { ...value, ...patch };
    for (const k of Object.keys(next) as (keyof SearchFilters)[]) {
      if (next[k] === undefined || next[k] === false) delete next[k];
    }
    delete next.page;
    onChange(next);
  };

  const maxDollars = options ? Math.max(Math.ceil(options.maxDailyRateCents / 100), 1) : 0;
  const priceStep = maxDollars > 100 ? 5 : 1;
  const sliderValue = options ? Math.min(value.max ?? maxDollars, maxDollars) : 0;
  const radii = options ? distanceOptions(options.maxRadiusMiles) : [];
  const currentRadius = value.dist ?? options?.defaultRadiusMiles ?? 0;

  function locateMe() {
    if (!navigator.geolocation) {
      toast.error("Your browser can't share a location.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        set({
          lat: Math.round(pos.coords.latitude * 1000) / 1000,
          lng: Math.round(pos.coords.longitude * 1000) / 1000,
          zip: undefined,
        }),
      () => toast.error("Couldn't get your location. Check your browser's permission."),
      { timeout: 8000, maximumAge: 300_000 },
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <h2 className="text-title-lg text-foreground">Filters</h2>
        <Button variant="link" size="sm" onClick={onReset}>
          Reset all
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${uid}-sort`} className="text-label-lg text-foreground">
          Sort by
        </label>
        <Select
          id={`${uid}-sort`}
          value={value.sort ?? "relevance"}
          onValueChange={(sort) => set({ sort: sort as SearchSort })}
          options={SEARCH_SORT_OPTIONS.map((sort) => ({
            value: sort,
            label:
              sort === "relevance"
                ? "Recommended"
                : sort === "distance"
                  ? "Nearest"
                  : sort === "price_asc"
                    ? "Lowest price"
                    : "Top rated",
          }))}
        />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-label-lg text-foreground">Dates</legend>
        <DateRangePicker
          id={`${uid}-dates`}
          start={value.from ?? ""}
          end={value.to ?? ""}
          placeholder="Any dates"
          showLength={false}
          onChange={(from, to) =>
            set(from && to ? { from, to } : { from: undefined, to: undefined })
          }
        />
      </fieldset>

      <LocationPicker
        label="Location"
        onApplied={(place) => set({ zip: place.zip, lat: undefined, lng: undefined })}
      />

      <div className="flex flex-col gap-2">
        <label htmlFor={`${uid}-price`} className="text-label-lg text-foreground">
          Max daily price
        </label>
        <input
          id={`${uid}-price`}
          type="range"
          min={0}
          max={maxDollars}
          step={priceStep}
          value={sliderValue}
          disabled={!options || options.maxDailyRateCents === 0}
          aria-valuetext={value.max === undefined ? "Any price" : `Up to $${value.max} per day`}
          onChange={(e) => {
            const dollars = Number(e.target.value);
            set({ max: dollars >= maxDollars ? undefined : dollars });
          }}
          className="h-11 w-full accent-primary"
        />
        <p className="text-label-md text-muted-foreground" aria-hidden="true">
          {value.max === undefined ? "Any price" : `Up to $${value.max}/day`}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <label htmlFor={`${uid}-dist`} className="text-label-lg text-foreground">
          Distance
        </label>
        <Select
          id={`${uid}-dist`}
          value={String(currentRadius)}
          disabled={!options}
          onValueChange={(v) => set({ dist: Number(v) })}
          options={radii}
        />
        {value.lat !== undefined ? (
          <Button variant="tonal" size="sm" onClick={() => set({ lat: undefined, lng: undefined })}>
            <X aria-hidden="true" /> Using your location · Clear
          </Button>
        ) : (
          <Button variant="secondary" size="sm" onClick={locateMe}>
            <LocateFixed aria-hidden="true" /> Use my location
          </Button>
        )}
      </div>

      {options && options.categories.length > 0 ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-label-lg text-foreground">Category</legend>
          <div className="flex flex-wrap gap-2">
            {options.categories.map((c) => {
              const on = value.cat === c.slug;
              return (
                <button
                  key={c.slug}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set({ cat: on ? undefined : c.slug })}
                  className={cn(
                    "inline-flex min-h-11 items-center rounded-full border px-4 text-label-md transition-colors",
                    on
                      ? "border-primary bg-selected font-semibold text-selected-foreground"
                      : "border-border bg-card text-foreground hover:border-primary",
                  )}
                >
                  {c.name}
                </button>
              );
            })}
          </div>
        </fieldset>
      ) : null}

      <div className="flex flex-col border-t border-border pt-2">
        <SwitchField
          label="Delivery available"
          checked={value.delivery === true}
          onCheckedChange={(on) => set({ delivery: on })}
        />
        <SwitchField
          label="Bidding only"
          checked={value.bidding === true}
          onCheckedChange={(on) => set({ bidding: on })}
        />
      </div>
    </div>
  );
}
