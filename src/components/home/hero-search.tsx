"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { Input } from "@/components/ui/input";
import { zipExists } from "@/lib/api/search";
import { toSearchString, type SearchFilters } from "@/lib/search/filters";

/** What / where / when. Submitting opens /search with the same filters the results page reads. */
export function HeroSearch() {
  const router = useRouter();
  const uid = useId();
  const [q, setQ] = useState("");
  // What the visitor sees in the field, and the ZIP it resolves to (typed, or from a suggestion).
  const [where, setWhere] = useState("");
  const [pickedZip, setPickedZip] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [errors, setErrors] = useState<{ zip?: string; dates?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    const zipText = pickedZip || where.trim();
    if (zipText && !/^\d{5}$/.test(zipText)) next.zip = "Pick a suggestion or enter a 5-digit ZIP code.";
    if ((from && !to) || (!from && to)) next.dates = "Choose both a pickup and a return date.";
    else if (from && to && to < from) next.dates = "Return can't be before pickup.";
    if (!next.zip && zipText) {
      setBusy(true);
      try {
        if (!(await zipExists(zipText))) next.zip = "We don't have that ZIP code.";
      } catch {
        next.zip = "Couldn't check that ZIP code. Try again.";
      } finally {
        setBusy(false);
      }
    }
    setErrors(next);
    if (next.zip || next.dates) return;

    const filters: SearchFilters = {};
    if (q.trim()) filters.q = q.trim();
    if (zipText) filters.zip = zipText;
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
      className="grid gap-3 rounded-xl border border-border bg-card p-4 shadow-card md:grid-cols-2 lg:grid-cols-6 lg:items-start"
    >
      <div className="flex flex-col gap-1 md:col-span-2 lg:col-span-2">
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
        <label htmlFor={`${uid}-zip`} className="text-label-md text-muted-foreground">
          City or ZIP code
        </label>
        <AddressAutocomplete
          id={`${uid}-zip`}
          kind="place"
          placeholder="Omaha or 68132"
          maxLength={80}
          value={where}
          aria-invalid={errors.zip ? true : undefined}
          aria-describedby={errors.zip ? errorId("zip") : undefined}
          onValueChange={(text) => {
            setWhere(text);
            setPickedZip("");
          }}
          onSelect={(place) => {
            setWhere([place.neighborhood || place.city, place.state].filter(Boolean).join(", ") || place.zip);
            setPickedZip(place.zip);
          }}
        />
        {errors.zip ? (
          <p id={errorId("zip")} role="alert" className="text-label-md text-destructive-foreground">
            {errors.zip}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1 md:col-span-2 lg:col-span-2">
        <label htmlFor={`${uid}-dates`} className="text-label-md text-muted-foreground">
          Pickup and return
        </label>
        <DateRangePicker
          id={`${uid}-dates`}
          start={from}
          end={to}
          placeholder="Add dates"
          aria-invalid={errors.dates ? true : undefined}
          aria-describedby={errors.dates ? errorId("dates") : undefined}
          onChange={(s, e) => {
            setFrom(s);
            setTo(e);
          }}
        />
      </div>
      <Button type="submit" size="lg" loading={busy} className="md:col-span-2 lg:col-span-1 lg:mt-6">
        <Search aria-hidden="true" />
        Search
      </Button>
      {errors.dates ? (
        <p
          id={errorId("dates")}
          role="alert"
          className="text-label-md text-destructive-foreground md:col-span-2 lg:col-span-6"
        >
          {errors.dates}
        </p>
      ) : null}
    </form>
  );
}
