"use client";

import { useMemo, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { BlockedCalendar, daysToRanges, rangesToDays } from "@/components/owner/blocked-calendar";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";

const fmt = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

const todayIso = () => {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
};

const describe = (r: { startsOn: string; endsOn: string }) =>
  r.startsOn === r.endsOn ? fmt(r.startsOn) : `${fmt(r.startsOn)} – ${fmt(r.endsOn)}`;

/** Step 4 (07b): pick the days the item can't be rented. Everything else is open. */
export function StepAvailability({ data, config, error, saving, save, back }: StepProps) {
  const [days, setDays] = useState<Set<string>>(() => rangesToDays(data.blocked));
  const [local, setLocal] = useState<string | null>(null);
  const locked = useMemo(() => rangesToDays(data.locks.lockedRanges), [data.locks.lockedRanges]);

  const toggle = (d: string) =>
    setDays((cur) => {
      const next = new Set(cur);
      if (!next.delete(d)) next.add(d);
      return next;
    });

  function submit() {
    const ranges = daysToRanges(days, todayIso());
    if (ranges.length > config.maxBlockedRanges) {
      setLocal(`You can block at most ${config.maxBlockedRanges} separate date ranges.`);
      return;
    }
    setLocal(null);
    void save("availability", { ranges, expectedUpdatedAt: data.updatedAt });
  }

  const summary = daysToRanges(days, todayIso());
  const serverError = fieldError(error, [
    "invalid_range",
    "range_in_past",
    "too_many_ranges",
    "locked_dates",
  ]);

  return (
    <StepShell
      title="Availability"
      description="Your item is open every day unless you block dates. Select a day to block it, select it again to open it."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
    >
      {data.locks.lockedRanges.length > 0 ? (
        <Banner
          tone="info"
          title="Some dates are already taken"
          description={`Booked or auction dates can't be blocked: ${data.locks.lockedRanges.map(describe).join(", ")}.`}
        />
      ) : null}
      <BlockedCalendar days={days} onToggle={toggle} locked={locked} />
      <p className="text-body-md text-muted-foreground" aria-live="polite">
        {summary.length === 0
          ? "No blocked dates. Every day is open."
          : `Blocked: ${summary.map(describe).join(", ")}.`}
      </p>
      {local ?? serverError ? (
        <p role="alert" className="text-body-md text-destructive">
          {local ?? error?.message}
        </p>
      ) : null}
    </StepShell>
  );
}
