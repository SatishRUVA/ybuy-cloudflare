"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  addDays,
  daysInMonth,
  firstWeekday,
  parseIso,
  shiftDayByMonths,
  shiftMonth,
  toIso,
  type DayKind,
} from "@/lib/dates/range";
import { cn } from "@/lib/utils/cn";

export type CalendarCell = {
  /** Accessible name, e.g. "Friday, December 18, 2026, pickup date". */
  label: string;
  disabled: boolean;
  /** "solid" is a filled circle with no band (single-day toggles). */
  kind: DayKind | "solid";
  /** Toggle mode only: sets aria-pressed. */
  pressed?: boolean;
  /** Draws a strike-through (booked days). */
  struck?: boolean;
  /** Short tooltip, e.g. "Return only". */
  hint?: string;
};

type Month = { y: number; m: number };

type CalendarMonthProps = {
  /** Today as YYYY-MM-DD; earlier days can't be focused and the previous arrow stops here. */
  today: string;
  /** Day to show and focus first; defaults to today. */
  initialDay?: string;
  /**
   * "range": ARIA grid, disabled days stay focusable (aria-disabled) so a tap can explain why.
   * "toggle": a group of aria-pressed buttons; disabled days use the real disabled attribute.
   */
  mode: "range" | "toggle";
  cell: (day: string) => CalendarCell;
  /** Called for every activation, including aria-disabled days; the caller decides. */
  onActivate: (day: string) => void;
  /** Controlled month, used by the two-month range view. */
  month?: Month;
  onMonthChange?: (month: Month) => void;
  /** The range view keeps one arrow per side; standalone months keep both. */
  showPrevious?: boolean;
  showNext?: boolean;
  className?: string;
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const titleFmt = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const longFmt = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** "Friday, December 18, 2026" for a calendar day. */
export function formatLongDay(iso: string): string {
  return longFmt.format(new Date(`${iso}T00:00:00Z`));
}

function monthOf(iso: string) {
  const { y, m } = parseIso(iso);
  return { y, m };
}

/**
 * One-month calendar with previous/next arrows, Sun-Sat header and roving-tabindex keyboard
 * support (arrows move by day/week, Page Up/Down by month, Shift+Page by year). Selection
 * semantics live in the caller. Colours are tokens only.
 */
export function CalendarMonth({
  today,
  initialDay,
  mode,
  cell,
  onActivate,
  month: monthProp,
  onMonthChange,
  showPrevious = true,
  showNext = true,
  className,
}: CalendarMonthProps) {
  const titleId = useId();
  const start = initialDay && initialDay >= today ? initialDay : today;
  const [ownMonth, setOwnMonth] = useState<Month>(() => monthProp ?? monthOf(start));
  const [focusDay, setFocusDay] = useState(start);
  const grid = useRef<HTMLDivElement>(null);
  const wantFocus = useRef(false);
  const month = monthProp ?? ownMonth;

  const total = daysInMonth(month.y, month.m);
  const lead = firstWeekday(month.y, month.m);
  const title = titleFmt.format(new Date(Date.UTC(month.y, month.m, 1)));
  const now = monthOf(today);
  const atNow = month.y === now.y && month.m === now.m;

  const inMonth = (iso: string) => {
    const p = monthOf(iso);
    return p.y === month.y && p.m === month.m;
  };
  const tabDay = inMonth(focusDay)
    ? focusDay
    : atNow
      ? today
      : toIso(month.y, month.m, 1);

  useEffect(() => {
    if (!wantFocus.current) return;
    wantFocus.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-date="${focusDay}"]`)?.focus();
  }, [focusDay, month.y, month.m]);

  function setMonth(next: Month) {
    if (!monthProp) setOwnMonth(next);
    onMonthChange?.(next);
  }

  function moveFocus(next: string) {
    const clamped = next < today ? today : next;
    wantFocus.current = true;
    setFocusDay(clamped);
    setMonth(monthOf(clamped));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const from = tabDay;
    const dow = (lead + parseIso(from).d - 1) % 7;
    let next: string | null = null;
    switch (e.key) {
      case "ArrowLeft":
        next = addDays(from, -1);
        break;
      case "ArrowRight":
        next = addDays(from, 1);
        break;
      case "ArrowUp":
        next = addDays(from, -7);
        break;
      case "ArrowDown":
        next = addDays(from, 7);
        break;
      case "Home":
        next = addDays(from, -dow);
        break;
      case "End":
        next = addDays(from, 6 - dow);
        break;
      case "PageUp":
        next = shiftDayByMonths(from, e.shiftKey ? -12 : -1);
        break;
      case "PageDown":
        next = shiftDayByMonths(from, e.shiftKey ? 12 : 1);
        break;
      default:
        return;
    }
    e.preventDefault();
    moveFocus(next);
  }

  function step(by: number) {
    setMonth(shiftMonth(month.y, month.m, by));
  }

  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: total }, (_, i) => toIso(month.y, month.m, i + 1)),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  const weeks = Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
  const isRange = mode === "range";

  const navButton =
    "inline-flex size-11 items-center justify-center rounded-full text-foreground hover:bg-surface-low disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <div className={cn("flex w-full max-w-sm flex-col gap-2", className)}>
      <div className="grid grid-cols-[2.75rem_1fr_2.75rem] items-center">
        {showPrevious ? (
          <button
            type="button"
            aria-label="Previous month"
            disabled={atNow}
            onClick={() => step(-1)}
            className={navButton}
          >
            <ChevronLeft aria-hidden="true" className="size-5" />
          </button>
        ) : (
          <span aria-hidden="true" className="size-11" />
        )}
        <h3 id={titleId} aria-live="polite" className="text-center text-title-md text-foreground">
          {title}
        </h3>
        {showNext ? (
          <button type="button" aria-label="Next month" onClick={() => step(1)} className={navButton}>
            <ChevronRight aria-hidden="true" className="size-5" />
          </button>
        ) : (
          <span aria-hidden="true" className="size-11" />
        )}
      </div>

      <div
        ref={grid}
        role={isRange ? "grid" : "group"}
        aria-labelledby={isRange ? titleId : undefined}
        aria-label={isRange ? undefined : `Dates in ${title}`}
        onKeyDown={onKeyDown}
        className="flex flex-col"
      >
        <div role={isRange ? "row" : undefined} aria-hidden={isRange ? undefined : true} className="grid grid-cols-7">
          {WEEKDAYS.map((w) => (
            <span
              key={w}
              role={isRange ? "columnheader" : undefined}
              className="py-1 text-center text-label-md text-muted-foreground"
            >
              {w}
            </span>
          ))}
        </div>
        {weeks.map((week, wi) => (
          <div key={wi} role={isRange ? "row" : undefined} className="grid grid-cols-7">
            {week.map((day, di) => {
              if (!day) return <span key={`pad-${wi}-${di}`} role={isRange ? "gridcell" : undefined} />;
              const c = cell(day);
              const solid = c.kind === "start" || c.kind === "end" || c.kind === "single" || c.kind === "solid";
              return (
                <div
                  key={day}
                  role={isRange ? "gridcell" : undefined}
                  aria-selected={isRange ? c.kind !== null : undefined}
                  className="relative flex h-11 items-center justify-center"
                >
                  {c.kind === "middle" || c.kind === "start" || c.kind === "end" ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "absolute inset-y-0 bg-selected",
                        c.kind === "start" && "right-0 left-1/2",
                        c.kind === "end" && "right-1/2 left-0",
                        c.kind === "middle" && "inset-x-0",
                        c.kind === "middle" && di === 0 && "rounded-l-full",
                        c.kind === "middle" && di === 6 && "rounded-r-full",
                      )}
                    />
                  ) : null}
                  <button
                    type="button"
                    data-date={day}
                    data-kind={c.kind ?? undefined}
                    data-disabled={c.disabled ? "true" : undefined}
                    aria-label={c.label}
                    title={c.hint}
                    aria-pressed={isRange ? undefined : c.pressed}
                    aria-disabled={isRange && c.disabled ? true : undefined}
                    disabled={!isRange && c.disabled}
                    tabIndex={day === tabDay ? 0 : -1}
                    onClick={() => onActivate(day)}
                    className={cn(
                      "relative inline-flex size-11 items-center justify-center rounded-full text-body-md",
                      solid
                        ? "bg-primary text-primary-foreground"
                        : c.kind === "middle"
                          ? "text-selected-foreground hover:bg-surface-high"
                          : "text-foreground hover:bg-surface-low",
                      c.disabled && "cursor-not-allowed text-muted-foreground opacity-40 hover:bg-transparent",
                      c.struck && "line-through",
                      day === today &&
                        "after:absolute after:bottom-1.5 after:size-1 after:rounded-full after:bg-current",
                    )}
                  >
                    {parseIso(day).d}
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export type CalendarRangeProps = {
  /** Today as YYYY-MM-DD; earlier days can't be picked. */
  today: string;
  /** Day to show and focus first; defaults to today. */
  initialDay?: string;
  cell: (day: string) => CalendarCell;
  onActivate: (day: string) => void;
  className?: string;
};

/**
 * Airbnb-style two-month range calendar. The left month owns the previous arrow and the right
 * month owns the next arrow, so navigation moves both panels together. Stacks below md.
 */
export function CalendarRange({ today, initialDay, cell, onActivate, className }: CalendarRangeProps) {
  const start = initialDay && initialDay >= today ? initialDay : today;
  const [month, setMonth] = useState<Month>(() => monthOf(start));
  const nextMonth = shiftMonth(month.y, month.m, 1);

  return (
    <div className={cn("flex w-full flex-col gap-4", className)} data-testid="calendar-range">
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <CalendarMonth
          today={today}
          initialDay={start}
          mode="range"
          month={month}
          onMonthChange={setMonth}
          showPrevious
          showNext={false}
          cell={cell}
          onActivate={onActivate}
          className="mx-auto max-w-none"
        />
        <CalendarMonth
          today={today}
          initialDay={start}
          mode="range"
          month={nextMonth}
          onMonthChange={(m) => setMonth(shiftMonth(m.y, m.m, -1))}
          showPrevious={false}
          showNext
          cell={cell}
          onActivate={onActivate}
          className="mx-auto max-w-none"
        />
      </div>
    </div>
  );
}
