"use client";

import { Clock } from "lucide-react";
import { useEffect, useState } from "react";
import { slaFor } from "@/lib/staff/sla";
import { cn } from "@/lib/utils/cn";
import type { CaseSummary } from "./types";

const TONE = {
  error: "bg-destructive-container text-destructive-foreground",
  warning: "bg-warning-container text-warning-foreground",
  neutral: "bg-surface-low text-muted-foreground",
  success: "bg-success-container text-success-foreground",
} as const;

/** The case's next deadline. Re-reads the clock every minute; due times come from the server. */
export function SlaChip({ c, supportOpen }: { c: CaseSummary; supportOpen: boolean }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);
  if (now === null) return null;
  const sla = slaFor(c, now, supportOpen);
  return (
    <span className={cn("inline-flex min-h-6 items-center gap-1 rounded-full px-2 text-label-sm whitespace-nowrap", TONE[sla.tone])}>
      <Clock aria-hidden="true" className="size-3.5" />
      {sla.label}
    </span>
  );
}
