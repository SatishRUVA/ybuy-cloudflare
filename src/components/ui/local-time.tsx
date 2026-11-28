"use client";

import { useEffect, useState } from "react";
import { formatDateTime } from "@/lib/dashboard/format";

/**
 * A moment shown in the viewer's own time zone. The server doesn't know the zone (on Cloudflare it
 * is UTC), so the first render, on the server and in the browser, is the same UTC text; the effect
 * then switches to local time. Formatting local time during render would mismatch on hydration
 * (React error 418), which also stalled client navigation in the e2e runs.
 */
export function LocalTime({ iso, prefix = "", suffix = "" }: { iso: string; prefix?: string; suffix?: string }) {
  const [text, setText] = useState(() => formatDateTime(iso, "UTC"));
  useEffect(() => {
    setText(formatDateTime(iso));
  }, [iso]);
  return (
    <time dateTime={iso}>
      {prefix}
      {text}
      {suffix}
    </time>
  );
}
