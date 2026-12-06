"use client";

import type { HandoffWindow } from "@/lib/dashboard/schema";
import { handoffSummary } from "@/lib/dashboard/format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";
import { formatWindow } from "./format";

/**
 * A handoff window in the listing's time. The listing's abbreviation appears after hydration
 * when the viewer is in another zone (the server can't know the viewer's zone).
 */
export function ListingWindow({ start, end, date, tz }: { start: string; end: string; date?: string; tz?: string | null | undefined }) {
  const viewerTz = useViewerTimeZone();
  return <>{formatWindow(start, end, { tz, viewerTz, date })}</>;
}

export function HandoffSummary({ handoff, windows }: { handoff: "pickup" | "delivery"; windows: HandoffWindow[] }) {
  const viewerTz = useViewerTimeZone();
  return <>{handoffSummary(handoff, windows, viewerTz)}</>;
}
