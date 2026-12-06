"use client";

import { useId } from "react";
import { ErrorState } from "@/components/ui/error-state";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatSlotDay, formatSlotRange } from "@/lib/handoff/format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";
import type { PickupSlots } from "@/lib/handoff/types";

type Query = {
  data: PickupSlots | undefined;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
  refetch: () => unknown;
};

/**
 * One pickup or return window for a given day. The server lists the open windows (and which are
 * full); this only shows them in the listing's time zone. Renders nothing while the owner has set
 * no pickup hours, because such a listing books without a window.
 */
export function PickupWindowPicker({
  label,
  query,
  value,
  onChange,
  after,
  testId,
}: {
  label: string;
  query: Query;
  value: string | null;
  onChange: (start: string) => void;
  /** Hide windows that start at or before this instant (the return must follow the pickup). */
  after?: string | null;
  testId?: string;
}) {
  const id = useId();
  const viewerTz = useViewerTimeZone();
  if (query.isError) {
    return (
      <ErrorState
        title="Couldn't load pickup windows"
        description="Check your connection and try again."
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  }
  if (query.isPending || !query.data) return <Skeleton className="h-24 w-full" />;
  const { slots, configured, timezone } = query.data;
  if (!configured) return null;
  const open = after ? slots.filter((s) => Date.parse(s.start) > Date.parse(after)) : slots;
  const day = slots[0] ? formatSlotDay(slots[0].start, timezone) : null;
  if (open.length === 0) {
    return (
      <div className="flex flex-col gap-1" data-testid={testId}>
        <p className="text-label-md text-foreground">{label}</p>
        <p className="text-body-md text-muted-foreground">
          No pickup windows are open{day ? ` on ${day}` : " that day"}. Try other dates.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <p id={id} className="text-label-md text-foreground">
        {label} · {formatSlotDay(open[0]!.start, timezone)}
      </p>
      <RadioCardGroup
        aria-labelledby={id}
        value={value ?? ""}
        onValueChange={onChange}
        className="grid-cols-2 sm:grid-cols-3"
      >
        {open.map((s) => (
          <RadioCard
            key={s.start}
            value={s.start}
            title={formatSlotRange(s.start, s.end, timezone, viewerTz)}
            disabled={s.full}
            unavailableLabel="Full"
            className="p-3"
          />
        ))}
      </RadioCardGroup>
    </div>
  );
}

/** True once the picker's day needs a choice (hours set) and none is made yet. */
export function windowMissing(data: PickupSlots | undefined, value: string | null): boolean {
  return data !== undefined && data.configured && value === null;
}
