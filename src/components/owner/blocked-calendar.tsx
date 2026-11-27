"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils/cn";

export type DateRange = { startsOn: string; endsOn: string };

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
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

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Month view for blocking dates. Each day is a toggle button (aria-pressed), so it works with a
 * keyboard and a screen reader without a custom grid widget. Past days and days the server has
 * locked (bookings, auctions) are disabled.
 */
export function BlockedCalendar({
  days,
  onToggle,
  locked,
}: {
  days: Set<string>;
  onToggle: (day: string) => void;
  locked: Set<string>;
}) {
  const [today, setToday] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ y: number; m: number } | null>(null);
  useEffect(() => {
    const n = new Date();
    setToday(iso(n.getFullYear(), n.getMonth(), n.getDate()));
    setCursor({ y: n.getFullYear(), m: n.getMonth() });
  }, []);
  if (!today || !cursor) {
    return <div className="h-72 max-w-sm rounded-lg border border-border" aria-hidden="true" />;
  }

  const first = new Date(cursor.y, cursor.m, 1);
  const count = new Date(cursor.y, cursor.m + 1, 0).getDate();
  const title = first.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const step = (by: number) => {
    const d = new Date(cursor.y, cursor.m + by, 1);
    setCursor({ y: d.getFullYear(), m: d.getMonth() });
  };
  const atNow = cursor.y === Number(today.slice(0, 4)) && cursor.m === Number(today.slice(5, 7)) - 1;

  return (
    <div className="flex max-w-sm flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label="Previous month"
          disabled={atNow}
          onClick={() => step(-1)}
          className="inline-flex size-11 items-center justify-center rounded-md text-foreground hover:bg-surface-low disabled:opacity-40"
        >
          <ChevronLeft aria-hidden="true" className="size-5" />
        </button>
        <h3 aria-live="polite" className="text-title-md text-foreground">
          {title}
        </h3>
        <button
          type="button"
          aria-label="Next month"
          onClick={() => step(1)}
          className="inline-flex size-11 items-center justify-center rounded-md text-foreground hover:bg-surface-low"
        >
          <ChevronRight aria-hidden="true" className="size-5" />
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1" aria-hidden="true">
        {WEEKDAYS.map((w) => (
          <span key={w} className="py-1 text-center text-label-md text-muted-foreground">
            {w}
          </span>
        ))}
      </div>
      <div role="group" aria-label={`Dates in ${title}`} className="grid grid-cols-7 gap-1">
        {Array.from({ length: first.getDay() }, (_, i) => (
          <span key={`pad-${i}`} />
        ))}
        {Array.from({ length: count }, (_, i) => {
          const day = iso(cursor.y, cursor.m, i + 1);
          const past = day < today;
          const isLocked = locked.has(day);
          const blocked = days.has(day);
          const label = new Date(`${day}T00:00:00`).toLocaleDateString("en-US", {
            weekday: "long",
            month: "long",
            day: "numeric",
          });
          return (
            <button
              key={day}
              type="button"
              aria-pressed={blocked}
              aria-label={`${label}${isLocked ? ", booked" : blocked ? ", blocked" : ""}`}
              disabled={past || isLocked}
              onClick={() => onToggle(day)}
              className={cn(
                "inline-flex size-11 items-center justify-center rounded-md text-body-md",
                blocked ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-surface-low",
                isLocked && "bg-surface-high text-muted-foreground line-through",
                past && !isLocked && "text-muted-foreground opacity-40",
              )}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}
