"use client";

import { CalendarDays } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cloneElement, isValidElement, useState, useSyncExternalStore, type ReactElement } from "react";
import { Button } from "@/components/ui/button";
import { CalendarRange, formatLongDay, type CalendarCell } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { fieldClasses } from "@/components/ui/input";
import {
  dayKind,
  disabledReason,
  isBlocked,
  nextSelection,
  reasonMessage,
  rentalLength,
  toIso,
  type DayRange,
  type RangeRules,
  type Selection,
} from "@/lib/dates/range";
import { cn } from "@/lib/utils/cn";

export type DateRangePickerProps = {
  id?: string;
  /** Pickup, YYYY-MM-DD, or "". */
  start: string;
  /** Return, YYYY-MM-DD, or "". */
  end: string;
  /** Called with both days once a range is complete, or "" and "" when cleared. */
  onChange: (start: string, end: string) => void;
  /** Booked or owner-blocked days from the server. */
  blockedRanges?: DayRange[];
  /** Fewest / most days between pickup and return (from config). */
  minDays?: number;
  maxDays?: number;
  placeholder?: string;
  /** Called each time the calendar opens (refresh availability here). */
  onOpen?: () => void;
  /** True while availability is loading or refreshing. */
  checking?: boolean;
  /** Shows the rental length ("7 days") next to the range. */
  showLength?: boolean;
  /** Override "today" (tests); defaults to the viewer's local date when opened. */
  today?: string;
  className?: string;
  /** Optional custom trigger (e.g. the two-half booking-card ticket). Must be a single element. */
  trigger?: ReactElement;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
  "aria-required"?: true;
  "data-status"?: "success" | "warning";
};

const triggerFmt = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const fmt = (iso: string) => triggerFmt.format(new Date(`${iso}T00:00:00Z`));

/** "Fri, Dec 18 - Fri, Dec 25" */
export function formatTriggerRange(start: string, end: string): string {
  return `${fmt(start)} - ${fmt(end)}`;
}

function localToday(): string {
  const d = new Date();
  return toIso(d.getFullYear(), d.getMonth(), d.getDate());
}

const DESKTOP = "(min-width: 768px)";
function useIsDesktop(): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(DESKTOP);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(DESKTOP).matches,
    () => true,
  );
}

function plural(n: number): string {
  return `${n} ${n === 1 ? "day" : "days"}`;
}

function Panel({
  initial,
  rules,
  onCommit,
  onDone,
  checking,
}: {
  checking: boolean;
  initial: Selection;
  rules: RangeRules;
  onCommit: (start: string, end: string) => void;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState<Selection>(initial);
  const [message, setMessage] = useState<string | null>(null);
  // Once a range is complete the next click restarts, so nothing is limited by a pickup.
  const pickup = draft.end ? null : draft.start;

  function activate(day: string) {
    const reason = disabledReason(day, rules, pickup);
    if (reason) {
      setMessage(reasonMessage(reason));
      return;
    }
    setMessage(null);
    const next = nextSelection(draft, day);
    setDraft(next);
    if (next.start && next.end) onCommit(next.start, next.end);
  }

  function cell(day: string): CalendarCell {
    const reason = disabledReason(day, rules, pickup);
    const kind = dayKind(day, draft);
    let label = formatLongDay(day);
    if (kind === "single") label += ", pickup and return date";
    else if (kind === "start") label += ", pickup date";
    else if (kind === "end") label += ", return date";
    if (reason) label += ", unavailable";
    const returnOnly = !reason && pickup !== null && day > pickup && isBlocked(day, rules.blocked);
    if (returnOnly) label += ", return only";
    return { label, disabled: reason !== null, kind, struck: !returnOnly && day >= rules.today && isBlocked(day, rules.blocked),
      ...(returnOnly ? { hint: "Return only" } : {}),
    };
  }

  function clear() {
    setDraft({ start: null, end: null });
    setMessage(null);
    onCommit("", "");
  }

  return (
    <div className="flex flex-col gap-3" data-testid="date-range-panel">
      <CalendarRange
        today={rules.today}
        initialDay={draft.start ?? undefined}
        cell={cell}
        onActivate={activate}
      />
      <div
        role="status"
        aria-live="polite"
        data-testid="date-range-summary"
        className="min-h-12 text-center"
      >
        {message ? (
          <p className="text-label-md text-warning-foreground">{message}</p>
        ) : checking ? (
          <p className="text-label-md text-muted-foreground">Checking availability…</p>
        ) : draft.start && draft.end ? (
          <>
            <p className="text-title-md text-foreground">{formatTriggerRange(draft.start, draft.end)}</p>
            <p className="text-label-md text-muted-foreground">{plural(rentalLength(draft.start, draft.end))}</p>
          </>
        ) : (
          <p className="text-label-md text-muted-foreground">
            {draft.start ? "Now choose your return date." : "Choose your pickup date."}
          </p>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
        <Button type="button" variant="link" onClick={clear}>
          Clear
        </Button>
        <Button type="button" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}

/**
 * The one date-range picker for renters: a trigger button showing the range, opening a
 * two-month calendar (popover from md up, stacked full-width bottom sheet below). First click is
 * the pickup, second the return. Availability and length limits come from the caller (the server).
 */
export function DateRangePicker({
  id,
  start,
  end,
  onChange,
  blockedRanges = [],
  minDays,
  maxDays,
  placeholder = "Add dates",
  onOpen,
  checking = false,
  showLength = true,
  today: todayProp,
  className,
  trigger,
  ...aria
}: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const [today, setToday] = useState<string | undefined>(todayProp);
  const desktop = useIsDesktop();

  function handleOpen(next: boolean) {
    if (next) {
      setToday(todayProp ?? localToday());
      onOpen?.();
    }
    setOpen(next);
  }

  const rules: RangeRules | null = today
    ? {
        today,
        blocked: blockedRanges,
        ...(minDays !== undefined ? { minDays } : {}),
        ...(maxDays !== undefined ? { maxDays } : {}),
      }
    : null;
  const has = start !== "" && end !== "";

  const defaultTrigger = (
    <button
      id={id}
      type="button"
      {...aria}
      className={cn(
        fieldClasses,
        "inline-flex min-h-12 items-center gap-2 py-2 text-left",
        !has && "text-muted-foreground",
        className,
      )}
    >
      <CalendarDays aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" data-testid="date-range-value">
        {has ? formatTriggerRange(start, end) : placeholder}
      </span>
      {has && showLength ? (
        <span className="shrink-0 text-label-md text-muted-foreground" data-testid="date-range-length">
          {plural(rentalLength(start, end))}
        </span>
      ) : null}
    </button>
  );
  // Radix supplies open-state props and the ref by cloning this element, so callers' markup
  // stays the single interactive child while still receiving FormField's aria wiring.
  const triggerElement = isValidElement(trigger)
    ? cloneElement(trigger as ReactElement<Record<string, unknown>>, {
        ...aria,
        id,
        type: "button",
      })
    : defaultTrigger;

  const panel = rules ? (
    <Panel
      initial={{ start: has ? start : null, end: has ? end : null }}
      rules={rules}
      checking={checking}
      onCommit={onChange}
      onDone={() => setOpen(false)}
    />
  ) : null;

  if (!desktop) {
    return (
      <Dialog open={open} onOpenChange={handleOpen}>
        <DialogTrigger asChild>{triggerElement}</DialogTrigger>
        <DialogContent title="Select dates" className="items-stretch">
          {panel}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpen}>
      <PopoverPrimitive.Trigger asChild>{triggerElement}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={6}
          aria-label="Select dates"
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (e.currentTarget as HTMLElement)
              .querySelector<HTMLElement>('[data-date][tabindex="0"]')
              ?.focus();
          }}
          className="z-50 max-h-[var(--radix-popover-content-available-height)] w-[44rem] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-border bg-card p-4 shadow-raised data-[state=open]:animate-enter"
        >
          {panel}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
