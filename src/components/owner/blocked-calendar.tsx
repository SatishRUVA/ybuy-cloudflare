"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { formatLongDay } from "@/components/ui/calendar";
import { daysInMonth, firstWeekday, toIso } from "@/lib/dates/range";
import { cn } from "@/lib/utils/cn";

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

const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const DOW = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const monthIndex = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;

/**
 * Month view for blocking dates, laid out like the listing prototype (`.cal`): open days are mint,
 * blocked days striped, days outside the schedule plain. Each open day is a toggle button
 * (aria-pressed). Past days and days the server has locked (bookings, auctions) are disabled.
 */
export function BlockedCalendar({
  days,
  onToggle,
  locked,
  outside,
  initialDay,
  lastDay,
}: {
  days: Set<string>;
  onToggle: (day: string) => void;
  locked: Set<string>;
  /** Days outside the owner's schedule (not open, before notice, after the window): not tappable. */
  outside?: (day: string) => boolean;
  /** First month shown, and the earliest one the owner can go back to. */
  initialDay?: string;
  /** The latest month the owner can go forward to. */
  lastDay?: string;
}) {
  const [today, setToday] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const n = new Date();
    setToday(toIso(n.getFullYear(), n.getMonth(), n.getDate()));
  }, []);
  // A new start month (another "opens on" date) shows that month again.
  useEffect(() => setOffset(0), [initialDay]);
  if (!today) {
    return <div className="mx-auto aspect-[7/6] max-w-110" aria-hidden="true" />;
  }

  const first = initialDay && initialDay > today ? initialDay : today;
  const base = monthIndex(first) + offset;
  const y = Math.floor(base / 12);
  const m = base % 12;
  const maxOffset = lastDay ? Math.max(monthIndex(lastDay) - monthIndex(first), 0) : 12;
  const lead = (firstWeekday(y, m) + 6) % 7;
  const cells = Array.from({ length: daysInMonth(y, m) }, (_, i) => toIso(y, m, i + 1));

  return (
    <div>
      <div className="mx-auto mt-3.5 mb-2 flex max-w-110 items-center justify-between">
        <button
          type="button"
          aria-label="Previous month"
          disabled={offset <= 0}
          onClick={() => setOffset((o) => o - 1)}
          className="grid size-11 cursor-pointer place-items-center rounded-full border border-border bg-card disabled:cursor-not-allowed disabled:opacity-35"
        >
          <ChevronLeft aria-hidden="true" className="size-5" />
        </button>
        <b aria-live="polite" className="text-body-lg font-semibold text-foreground">
          {MONTH.format(new Date(Date.UTC(y, m, 1)))}
        </b>
        <button
          type="button"
          aria-label="Next month"
          disabled={offset >= maxOffset}
          onClick={() => setOffset((o) => o + 1)}
          className="grid size-11 cursor-pointer place-items-center rounded-full border border-border bg-card disabled:cursor-not-allowed disabled:opacity-35"
        >
          <ChevronRight aria-hidden="true" className="size-5" />
        </button>
      </div>
      <div className="mx-auto grid max-w-110 grid-cols-7 gap-1">
        {DOW.map((d) => (
          <div key={d} aria-hidden="true" className="py-1 text-center text-label-sm font-semibold text-muted-foreground">
            {d}
          </div>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <div key={`lead-${i}`} />
        ))}
        {cells.map((day) => {
          const isLocked = locked.has(day);
          const closed = day < today || isLocked || (outside?.(day) ?? false);
          const blocked = days.has(day) && !closed;
          const state = isLocked ? "booked" : closed ? "outside your schedule" : blocked ? "blocked" : "open";
          return (
            <button
              key={day}
              type="button"
              disabled={closed}
              aria-pressed={closed ? undefined : blocked}
              aria-label={`${formatLongDay(day)}, ${state}`}
              onClick={() => onToggle(day)}
              className={cn(
                "relative aspect-square min-h-10 rounded-[10px] text-label-lg font-medium",
                closed
                  ? cn("cursor-default bg-transparent text-muted-foreground/55", isLocked && "line-through")
                  : blocked
                    ? "cursor-pointer bg-blocked-stripes text-destructive-foreground line-through hover:shadow-[inset_0_0_0_2px_var(--color-primary)]"
                    : "cursor-pointer bg-selected text-foreground hover:shadow-[inset_0_0_0_2px_var(--color-primary)]",
                day === today &&
                  "after:absolute after:bottom-1.25 after:left-1/2 after:size-1 after:-translate-x-1/2 after:rounded-full after:bg-current",
              )}
            >
              {Number(day.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** The calendar's key (`.legend`). */
export function CalendarLegend() {
  return (
    <div className="mt-3 flex flex-wrap gap-3.5 text-label-md font-normal text-muted-foreground">
      <span>
        <i aria-hidden="true" className="mr-1.5 inline-block size-3.5 rounded-[4px] bg-selected align-[-2px]" />
        Open
      </span>
      <span>
        <i aria-hidden="true" className="mr-1.5 inline-block size-3.5 rounded-[4px] bg-blocked-stripes-sm align-[-2px]" />
        Blocked by you
      </span>
      <span>
        <i aria-hidden="true" className="mr-1.5 inline-block size-3.5 rounded-[4px] border border-border align-[-2px]" />
        Outside your schedule
      </span>
    </div>
  );
}
