"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Pill } from "@/components/staff-app/ui";
import type { Tone } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

/** Status words and colours for the Trust & safety pages (prototype stPill). */
const STATUS: Record<string, [string, Tone]> = {
  open: ["Open", "amber"],
  needs_review: ["Needs review", "amber"],
  pending: ["Pending", "amber"],
  approved: ["Approved", "green"],
  rejected: ["Rejected", "red"],
  removed: ["Removed", "red"],
  dismissed: ["Dismissed", "neutral"],
  restricted: ["Restricted", "amber"],
  suspended: ["Suspended", "red"],
};

export function TrustStatus({ status }: { status: string }) {
  const [label, tone] = STATUS[status] ?? [status, "neutral" as Tone];
  return <Pill tone={tone}>{label}</Pill>;
}

/** Shown when the server refuses the list (not on the Trust & safety team). */
export function TrustNoAccess() {
  return <p className="px-4 py-10 text-center text-body-md text-muted-foreground">These pages are for the Trust &amp; safety team.</p>;
}

/** Loads one Trust & safety list; `denied` is true when the server says this isn't the person's team. */
export function useTrustList<T>(rpcName: string) {
  const rpc = useStaffRpc();
  const [data, setData] = useState<T | null>(null);
  const [denied, setDenied] = useState(false);
  const [now] = useState(() => Date.now());
  const load = useCallback(async () => {
    const r = await rpc<T>(rpcName, {}, { quiet: true });
    if (r) setData(r); else setDenied(true);
  }, [rpc, rpcName]);
  useEffect(() => { void load(); }, [load]);
  return { rpc, data, denied, load, now };
}

/** A customer's name, linking to their page (prototype .lk → openCust). */
export function AccountLink({ userId, children }: { userId: string; children: ReactNode }) {
  return <Link href={`/support/customers?customer=${userId}`} className="font-medium text-primary hover:underline">{children}</Link>;
}

/** A group of radio buttons with a legend (prototype pick()). */
export function Pick({ name, legend, options }: { name: string; legend: string; options: Array<{ value: string; label: string }> }) {
  return (
    <fieldset className="grid gap-1.5">
      <legend className="mb-1 text-label-md font-semibold">{legend}</legend>
      {options.map((o, i) => (
        <label key={o.value} className="flex items-center gap-2 text-body-md">
          <input type="radio" name={name} value={o.value} defaultChecked={i === 0} />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}
