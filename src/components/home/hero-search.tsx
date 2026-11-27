"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { zipExists } from "@/lib/api/search";
import { toSearchString, type SearchFilters } from "@/lib/search/filters";

/** Today as YYYY-MM-DD in the visitor's time zone (the earliest date they can pick up). */
function today() {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** What / where / when. Submitting opens /search with the same filters the results page reads. */
export function HeroSearch() {
  const router = useRouter();
  const uid = useId();
  const [q, setQ] = useState("");
  const [zip, setZip] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [errors, setErrors] = useState<{ zip?: string; dates?: string }>({});
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    const zipText = zip.trim();
    if (zipText && !/^\d{5}$/.test(zipText)) next.zip = "Enter a 5-digit ZIP code.";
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
          ZIP code
        </label>
        <Input
          id={`${uid}-zip`}
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={5}
          placeholder="68132"
          value={zip}
          aria-invalid={errors.zip ? true : undefined}
          aria-describedby={errors.zip ? errorId("zip") : undefined}
          onChange={(e) => setZip(e.target.value.replace(/\D/g, ""))}
        />
        {errors.zip ? (
          <p id={errorId("zip")} role="alert" className="text-label-md text-destructive-foreground">
            {errors.zip}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${uid}-from`} className="text-label-md text-muted-foreground">
          Pickup
        </label>
        <Input
          id={`${uid}-from`}
          type="date"
          min={today()}
          value={from}
          aria-invalid={errors.dates ? true : undefined}
          aria-describedby={errors.dates ? errorId("dates") : undefined}
          onChange={(e) => setFrom(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${uid}-to`} className="text-label-md text-muted-foreground">
          Return
        </label>
        <Input
          id={`${uid}-to`}
          type="date"
          min={from || today()}
          value={to}
          aria-invalid={errors.dates ? true : undefined}
          aria-describedby={errors.dates ? errorId("dates") : undefined}
          onChange={(e) => setTo(e.target.value)}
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
