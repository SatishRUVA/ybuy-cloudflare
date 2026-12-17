"use client";

import { Field, Pill, STextarea } from "@/components/staff-app/ui";
import type { Tone } from "@/lib/staff/format";

/** Status words and colours for the Finance pages (prototype stPill). */
const STATUS: Record<string, [string, Tone]> = {
  needs_approval: ["Needs approval", "amber"],
  refunded: ["Refunded", "green"],
  sending: ["Refunding", "blue"],
  failed: ["Failed", "red"],
  rejected: ["Rejected", "red"],
  cancelled: ["Cancelled", "neutral"],
  needs_response: ["Needs response", "red"],
  draft_saved: ["Draft saved in Stripe", "amber"],
  under_review: ["Under review", "blue"],
  won: ["Won", "green"],
  lost: ["Lost", "red"],
  held: ["Held", "amber"],
  pending: ["Pending", "amber"],
  paid: ["Paid", "green"],
};

export function StatusPill({ status }: { status: string }) {
  const [label, tone] = STATUS[status] ?? [status, "neutral" as Tone];
  return <Pill tone={tone}>{label}</Pill>;
}

/** "Reason (saved to the activity log)", required on every change (prototype why()). */
export function ReasonField({ placeholder, label = "Reason (saved to the activity log)" }: { placeholder: string; label?: string }) {
  return (
    <Field label={label}>
      <STextarea name="why" rows={2} required minLength={3} placeholder={placeholder} />
    </Field>
  );
}

/** Shown when the server refuses the list (not on the Finance team). */
export function NoAccess() {
  return <p className="px-4 py-10 text-center text-body-md text-muted-foreground">These pages are for the Finance team.</p>;
}
