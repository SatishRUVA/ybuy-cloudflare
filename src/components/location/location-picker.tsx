"use client";

import { useId, useState, type Ref } from "react";
import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { useLocation } from "@/lib/location/location-context";
import { placeName, recentChips, type Place } from "@/lib/location/places";
import { cn } from "@/lib/utils/cn";

const ZIP = /^\d{5}$/;

/**
 * "City or ZIP code" field plus the Recent chips. Picking a suggestion, Enter on a 5-digit ZIP or
 * a chip applies the place (the server checks the ZIP and saves it), then calls `onApplied`.
 * Shared by the location popup, the header location card and the search filters.
 */
export function LocationPicker({
  onApplied,
  inputRef,
  label = "City or ZIP code",
  labelClassName,
  className,
}: {
  onApplied?: (place: Place) => void;
  inputRef?: Ref<HTMLInputElement>;
  label?: string;
  labelClassName?: string;
  className?: string;
}) {
  const uid = useId();
  const { place: current, recent, apply, clearRecent } = useLocation();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chips = recentChips(recent, current);

  async function choose(place: Place, source: "selected" | "zip" | "recent") {
    setBusy(true);
    setError(null);
    const result = await apply(place, source);
    setBusy(false);
    if (result.ok) {
      setText("");
      onApplied?.(result.place);
    } else {
      setError(
        result.reason === "unknown_zip"
          ? "We don't have that ZIP yet. Try a nearby one."
          : "Couldn't change the location. Try again.",
      );
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const code = text.trim();
    if (ZIP.test(code)) void choose({ city: null, zip: code }, "zip");
    else if (code) setError("Pick a suggestion or enter a 5-digit ZIP code.");
  }

  const errorId = `${uid}-error`;
  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <form noValidate onSubmit={submit} className="flex flex-col gap-1.5">
        <label htmlFor={`${uid}-where`} className={cn("text-label-md font-semibold text-muted-foreground", labelClassName)}>
          {label}
        </label>
        <AddressAutocomplete
          id={`${uid}-where`}
          ref={inputRef}
          kind="city"
          maxLength={80}
          enterKeyHint="go"
          placeholder="e.g. Dallas or 75201"
          value={text}
          aria-busy={busy || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="min-h-13"
          onValueChange={(v) => {
            setText(v);
            if (error) setError(null);
          }}
          onSelect={(p) => {
            if (!ZIP.test(p.zip)) {
              setError("We don't have that place yet. Try a nearby ZIP.");
              return;
            }
            void choose({ city: p.city || null, zip: p.zip }, "selected");
          }}
        />
        {error ? (
          <p id={errorId} role="alert" className="text-label-md text-destructive-foreground">
            {error}
          </p>
        ) : null}
      </form>
      {chips.length > 0 ? (
        <div className="mt-1 flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span id={`${uid}-recent`} className="text-label-md font-semibold text-muted-foreground">
              Recent:
            </span>
            <button
              type="button"
              onClick={() => void clearRecent().catch(() => setError("Couldn't clear recent places. Try again."))}
              className="-my-3 inline-flex min-h-11 items-center px-1 text-label-md text-primary underline underline-offset-2"
            >
              Clear<span className="sr-only"> recent places</span>
            </button>
          </div>
          <ul aria-labelledby={`${uid}-recent`} className="flex flex-wrap gap-2">
            {chips.map((p) => (
              <li key={p.zip}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void choose(p, "recent")}
                  className="inline-flex min-h-11 items-center rounded-full border border-border bg-surface-low px-3.5 text-body-md text-foreground transition-colors hover:border-input hover:bg-surface-high disabled:opacity-60"
                >
                  {placeName(p)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
