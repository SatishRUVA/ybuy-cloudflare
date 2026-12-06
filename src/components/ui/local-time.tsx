"use client";

import {
  formatCalendarDate,
  formatDate,
  formatDateTime,
  formatRange,
  formatTime,
  formatUtc,
  type ZoneOption,
} from "@/lib/time/format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";

type Props = {
  iso: string;
  /** End of a range (variant "range"). */
  end?: string;
  variant?: "datetime" | "date" | "time" | "range";
  /** Fixed zone (e.g. the listing's for handoff windows). Omit for the viewer's zone. */
  tz?: string | null;
  showZone?: ZoneOption;
  /** Admin/audit: exact UTC in the tooltip. */
  utcTitle?: boolean;
  weekday?: boolean;
  year?: boolean;
  prefix?: string;
  suffix?: string;
  className?: string;
};

/**
 * A moment as text (docs/listing-rules.md, "Times"). Without `tz` it is shown in the viewer's
 * zone. The server can't know that zone, so the server render (and hydration) shows UTC with
 * its label and React switches to local time right after; formatting the device's zone during
 * render would mismatch on hydration (React error 418).
 */
export function LocalTime({
  iso,
  end,
  variant = "datetime",
  tz,
  showZone = false,
  utcTitle = false,
  weekday,
  year,
  prefix = "",
  suffix = "",
  className,
}: Props) {
  const viewerTz = useViewerTimeZone();
  const zone = tz ?? viewerTz ?? "UTC";
  const zoneOpt: ZoneOption = !tz && !viewerTz ? true : viewerTz ? showZone : showZone === true;
  const o = { tz: zone, showZone: zoneOpt, viewerTz, weekday, year };
  const text =
    variant === "time"
      ? formatTime(iso, o)
      : variant === "date"
        ? formatDate(iso, o)
        : variant === "range" && end
          ? formatRange(iso, end, o)
          : formatDateTime(iso, o);
  return (
    <time dateTime={iso} className={className} title={utcTitle ? formatUtc(iso) : undefined}>
      {prefix}
      {text}
      {suffix}
    </time>
  );
}

/** Admin and audit lists: the viewer's local time with its zone, exact UTC on hover. */
export function AdminTime({ iso, variant = "datetime" }: { iso: string | null | undefined; variant?: "datetime" | "date" }) {
  if (!iso || Number.isNaN(Date.parse(iso))) return <>{iso || "—"}</>;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return <time dateTime={iso}>{formatCalendarDate(iso, { year: true })}</time>;
  return <LocalTime iso={iso} variant={variant} year showZone utcTitle />;
}
