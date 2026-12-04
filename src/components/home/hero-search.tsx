"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import type { HomeLocation } from "@/lib/home/sections";
import { useSearchOptions } from "@/lib/queries/use-search";
import { rememberDistance } from "@/lib/search/distance-storage";
import { distanceOptions, toSearchString, type SearchFilters } from "@/lib/search/filters";

/** What / where / when. Submitting opens /search with the same filters the results page reads. */
export function HeroSearch({
  location,
  radiusMiles,
  onRadiusChange,
}: {
  location: HomeLocation;
  radiusMiles: number;
  onRadiusChange: (miles: number) => void;
}) {
  const router = useRouter();
  const uid = useId();
  const options = useSearchOptions();
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [datesError, setDatesError] = useState<string | undefined>();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    let error: string | undefined;
    if ((from && !to) || (!from && to)) error = "Choose both a pickup and a return date.";
    else if (from && to && to < from) error = "Return can't be before pickup.";
    setDatesError(error);
    if (error) return;

    // The centre is never typed: it comes from the location shared on load, or the server default.
    const filters: SearchFilters = { dist: radiusMiles };
    if (q.trim()) filters.q = q.trim();
    if (location.source === "browser") {
      filters.lat = location.lat;
      filters.lng = location.lng;
    } else if (location.source === "profile") {
      filters.zip = location.zip;
    }
    if (from && to) {
      filters.from = from;
      filters.to = to;
    }
    const qs = toSearchString(filters);
    router.push(qs ? `/search?${qs}` : "/search");
  }

  const errorId = (k: string) => `${uid}-${k}-error`;

  return (
    <form
      role="search"
      aria-label="Find a rental"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="grid gap-3 rounded-2xl bg-card p-4 shadow-hero sm:grid-cols-2"
    >
      <div className="flex flex-col gap-1 sm:col-span-2">
        <label htmlFor={`${uid}-q`} className="text-label-md text-muted-foreground">
          What do you need?
        </label>
        <Input
          id={`${uid}-q`}
          type="search"
          maxLength={100}
          placeholder="Ladder, tent, camera…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${uid}-dist`} className="text-label-md text-muted-foreground">
          Distance
        </label>
        <Select
          id={`${uid}-dist`}
          value={String(radiusMiles)}
          onValueChange={(v) => {
            const miles = Number(v);
            onRadiusChange(miles);
            rememberDistance(miles);
          }}
          options={distanceOptions(options.data?.maxRadiusMiles)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${uid}-dates`} className="text-label-md text-muted-foreground">
          Pickup and return
        </label>
        <DateRangePicker
          id={`${uid}-dates`}
          start={from}
          end={to}
          placeholder="Add dates"
          aria-invalid={datesError ? true : undefined}
          aria-describedby={datesError ? errorId("dates") : undefined}
          onChange={(s, e) => {
            setFrom(s);
            setTo(e);
          }}
        />
      </div>
      <Button type="submit" size="lg" className="sm:col-span-2">
        <Search aria-hidden="true" />
        Search
      </Button>
      {datesError ? (
        <p
          id={errorId("dates")}
          role="alert"
          className="text-label-md text-destructive-foreground sm:col-span-2"
        >
          {datesError}
        </p>
      ) : null}
    </form>
  );
}
