"use client";

import { useEffect, useRef } from "react";
import { crossedMilestone, formatTimeLeft, spokenTimeLeft } from "@/lib/auctions/view";
import { useNow } from "@/lib/queries/use-auction";
import { formatTime } from "@/lib/time/format";

/** Server time now, from the device clock plus the measured offset. */
export const serverNow = (deviceNowMs: number, offsetMs: number) => deviceNowMs + offsetMs;

/** "3:45pm" in the viewer's time zone. Client-only (event handlers); in JSX use <LocalTime>. */
export const formatClockTime = (iso: string) => formatTime(iso);

/**
 * Visible countdown to `targetIso` in server time. It is not a live region (it would speak every
 * second); `onMilestone` reports key moments (10 min, 5 min, 1 min…) for a polite announcement,
 * and `onElapsed` fires once when it reaches zero.
 */
export function Countdown({
  targetIso,
  offsetMs,
  onMilestone,
  onElapsed,
  className,
}: {
  targetIso: string;
  offsetMs: number;
  onMilestone?: (spoken: string) => void;
  onElapsed?: () => void;
  className?: string;
}) {
  const now = serverNow(useNow(1_000), offsetMs);
  const left = Date.parse(targetIso) - now;
  const prev = useRef<number | null>(null);
  const elapsedFor = useRef<string | null>(null);

  useEffect(() => {
    if (prev.current !== null) {
      const m = crossedMilestone(prev.current, left);
      if (m !== null) onMilestone?.(spokenTimeLeft(m));
    }
    prev.current = left;
    if (left <= 0 && elapsedFor.current !== targetIso) {
      elapsedFor.current = targetIso;
      onElapsed?.();
    }
  }, [left, targetIso, onMilestone, onElapsed]);

  return (
    <time dateTime={targetIso} className={className} suppressHydrationWarning>
      {formatTimeLeft(left)}
    </time>
  );
}
