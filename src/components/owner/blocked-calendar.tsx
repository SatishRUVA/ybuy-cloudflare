"use client";

import { useEffect, useState } from "react";
import { CalendarMonth, formatLongDay } from "@/components/ui/calendar";
import { toIso } from "@/lib/dates/range";

export type DateRange = { startsOn: string; endsOn: string };

const addDay = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const HORIZON_DAYS = 800;

/** Expands ranges into a set of ISO days (bounded so a bad range can't blow up the page). */
export function rangesToDays(ranges: DateRange[]): Set<string> {
  const out = new Set<string>();
  for (const r of ranges) {
    let d = r.startsOn;
    for (let i = 0; i < HORIZON_DAYS && d <= r.endsOn; i++) {
      out.add(d);
      d = addDay(d);
    }
  }
  return out;
}

/** Collapses consecutive days into ranges, dropping anything before `from`. */
export function daysToRanges(days: Set<string>, from: string): DateRange[] {
  const sorted = [...days].filter((d) => d >= from).sort();
  const out: DateRange[] = [];
  for (const d of sorted) {
    const last = out[out.length - 1];
    if (last && addDay(last.endsOn) === d) last.endsOn = d;
    else out.push({ startsOn: d, endsOn: d });
  }
  return out;
}

/**
 * Month view for blocking dates, styled like the renter date-range calendar but keeping its
 * single-day behaviour: each day is a toggle button (aria-pressed). Past days and days the
 * server has locked (bookings, auctions) are disabled.
 */
export function BlockedCalendar({
  days,
  onToggle,
  locked,
  outside,
  initialDay,
}: {
  days: Set<string>;
  onToggle: (day: string) => void;
  locked: Set<string>;
  /** Days outside the owner's schedule (not open, before notice, after the window): not tappable. */
  outside?: (day: string) => boolean;
  initialDay?: string;
}) {
  const [today, setToday] = useState<string | null>(null);
  useEffect(() => {
    const n = new Date();
    setToday(toIso(n.getFullYear(), n.getMonth(), n.getDate()));
  }, []);
  if (!today) {
    return <div className="h-72 max-w-sm rounded-lg border border-border" aria-hidden="true" />;
  }

  return (
    <div className="max-w-sm rounded-lg border border-border bg-card p-3">
      <CalendarMonth
        today={today}
        initialDay={initialDay}
        mode="toggle"
        cell={(day) => {
          const isLocked = locked.has(day);
          const isOutside = outside?.(day) ?? false;
          const blocked = days.has(day) && !isOutside;
          return {
            label: `${formatLongDay(day)}${isLocked ? ", booked" : isOutside ? ", outside your schedule" : blocked ? ", blocked" : ", open"}`,
            disabled: day < today || isLocked || isOutside,
            kind: blocked ? "solid" : null,
            pressed: blocked,
            struck: isLocked,
          };
        }}
        onActivate={(day) => {
          if (day >= today && !locked.has(day) && !(outside?.(day) ?? false)) onToggle(day);
        }}
      />
    </div>
  );
}
