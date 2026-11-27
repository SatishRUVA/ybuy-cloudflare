"use client";

import { LocateFixed, X } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { fieldClasses } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch";
import { zipExists } from "@/lib/api/search";
import type { SearchFilters } from "@/lib/search/filters";
import type { SearchOptions } from "@/lib/search/service";
import { cn } from "@/lib/utils/cn";

const RADIUS_CHOICES = [1, 5, 10, 25, 50, 100];

/** Search near a ZIP code. The ZIP is checked against zip_centroids before it is applied. */
function ZipField({
  zip,
  onZip,
  onClear,
}: {
  zip: string | undefined;
  onZip: (zip: string) => void;
  onClear: () => void;
}) {
  const uid = useId();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  async function submit() {
    const candidate = text.trim();
    if (!/^\d{5}$/.test(candidate)) {
      setError("Enter a 5-digit ZIP code.");
      return;
    }
    setChecking(true);
    setError(null);
    try {
      if (await zipExists(candidate)) {
        onZip(candidate);
        setText("");
      } else {
        setError("We don't have that ZIP code.");
      }
    } catch {
      setError("Couldn't check that ZIP code. Try again.");
    } finally {
      setChecking(false);
    }
  }

  if (zip) {
    return (
      <Button variant="tonal" size="sm" onClick={onClear}>
        <X aria-hidden="true" /> Near ZIP {zip} · Clear
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={`${uid}-zip`} className="text-label-md text-muted-foreground">
        Or search near a ZIP code
      </label>
      <div className="flex gap-2">
        <input
          id={`${uid}-zip`}
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={5}
          value={text}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${uid}-zip-error` : undefined}
          onChange={(e) => setText(e.target.value.replace(/\D/g, ""))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            }
          }}
          className={cn(fieldClasses, "min-h-12 min-w-0 flex-1")}
          placeholder="68132"
        />
        <Button variant="secondary" size="md" onClick={() => void submit()} loading={checking}>
          Set
        </Button>
      </div>
      {error ? (
        <p
          id={`${uid}-zip-error`}
          role="alert"
          className="text-label-md text-destructive-foreground"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}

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

  const maxDollars = options ? Math.max(Math.ceil(options.maxDailyRateCents / 100), 1) : 100;
  const priceStep = maxDollars > 100 ? 5 : 1;
  const sliderValue = Math.min(value.max ?? maxDollars, maxDollars);
  const radii = options
    ? [
        ...new Set([
          ...RADIUS_CHOICES.filter((r) => r <= options.maxRadiusMiles),
          options.defaultRadiusMiles,
        ]),
      ].sort((a, b) => a - b)
    : RADIUS_CHOICES;
  const currentRadius = value.dist ?? options?.defaultRadiusMiles ?? 25;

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

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 text-label-lg text-foreground">Dates</legend>
        <div className="grid grid-cols-2 gap-2">
          <label
            className="flex flex-col gap-1 text-label-md text-muted-foreground"
            htmlFor={`${uid}-from`}
          >
            From
            <input
              id={`${uid}-from`}
              type="date"
              className={cn(fieldClasses, "min-h-12")}
              value={value.from ?? ""}
              max={value.to}
              onChange={(e) =>
                set({
                  from: e.target.value || undefined,
                  to: e.target.value ? value.to : undefined,
                })
              }
            />
          </label>
          <label
            className="flex flex-col gap-1 text-label-md text-muted-foreground"
            htmlFor={`${uid}-to`}
          >
            To
            <input
              id={`${uid}-to`}
              type="date"
              className={cn(fieldClasses, "min-h-12")}
              value={value.to ?? ""}
              min={value.from}
              onChange={(e) => set({ to: e.target.value || undefined })}
            />
          </label>
        </div>
        {value.from && !value.to ? (
          <p className="text-label-md text-muted-foreground">
            Pick an end date to filter by availability.
          </p>
        ) : null}
      </fieldset>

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
        <select
          id={`${uid}-dist`}
          className={cn(fieldClasses, "min-h-12")}
          value={currentRadius}
          onChange={(e) => set({ dist: Number(e.target.value) })}
        >
          {radii.map((r) => (
            <option key={r} value={r}>
              Within {r} {r === 1 ? "mile" : "miles"}
            </option>
          ))}
        </select>
        <ZipField
          zip={value.zip}
          onZip={(zip) => set({ zip, lat: undefined, lng: undefined })}
          onClear={() => set({ zip: undefined })}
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
