import { Check } from "lucide-react";
import { formatDateSpan } from "@/components/booking/format";
import { LocalTime } from "@/components/ui/local-time";
import type { BookingTimeline, LegTimes } from "@/lib/dashboard/booking-timeline";
import { cn } from "@/lib/utils/cn";

const PICKED_UP = ["in_progress", "return_due", "overdue", "owner_review", "completed"];
const RETURNED = ["owner_review", "completed"];
const CONFIRMED = ["confirmed", "ready", ...PICKED_UP];
const STOPPED = ["cancelled", "expired", "declined", "no_show", "unresolved"];

function legDetail(leg: LegTimes | null | undefined, scheduled: string) {
  if (leg?.completedAt) return <LocalTime iso={leg.completedAt} />;
  if (leg?.windowStart && leg.windowEnd) return <LocalTime iso={leg.windowStart} end={leg.windowEnd} variant="range" prefix="Scheduled " />;
  return <>Scheduled {formatDateSpan(scheduled, scheduled)}</>;
}

/** Booking progress with the real times when known, else the scheduled dates (labelled as such). */
export function BookingProgress({
  status,
  startDate,
  endDate,
  role,
  timeline,
  confirmedAt,
}: {
  status: string;
  startDate: string;
  endDate: string;
  role: "renter" | "owner";
  timeline: BookingTimeline | null;
  /** From the detail response when the timeline read is unavailable. */
  confirmedAt?: string | null;
}) {
  const stopped = STOPPED.includes(status);
  const confirmed = timeline?.confirmedAt ?? confirmedAt ?? null;
  const steps = [
    { label: role === "owner" ? "Booking received" : "Booked", done: true, detail: timeline?.bookedAt ? <LocalTime iso={timeline.bookedAt} /> : null },
    { label: "Confirmed", done: !stopped && (Boolean(confirmed) || CONFIRMED.includes(status)), detail: confirmed ? <LocalTime iso={confirmed} /> : null },
    { label: "Picked up", done: PICKED_UP.includes(status), detail: stopped ? null : legDetail(timeline?.pickup, startDate) },
    { label: "Returned", done: RETURNED.includes(status), detail: stopped ? null : legDetail(timeline?.return, endDate) },
    {
      label: "Complete",
      done: status === "completed",
      detail: timeline?.completedAt ? <LocalTime iso={timeline.completedAt} /> : null,
    },
  ];
  const current = stopped ? -1 : steps.findIndex((s) => !s.done);
  return (
    <section aria-labelledby="progress-heading" className="rounded-lg border border-border bg-card p-5">
      <h2 id="progress-heading" className="mb-4 text-title-lg">Progress</h2>
      <ol className="flex flex-col">
        {steps.map((step, i) => (
          <li key={step.label} className="flex gap-3" aria-current={i === current ? "step" : undefined}>
            <div className="flex flex-col items-center">
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-6 shrink-0 place-items-center rounded-full border-2",
                  step.done ? "border-primary bg-primary text-primary-foreground" : i === current ? "border-primary bg-card" : "border-border bg-card",
                )}
              >
                {step.done ? <Check className="size-3.5" /> : null}
              </span>
              {i < steps.length - 1 ? (
                <span aria-hidden="true" className={cn("w-0.5 flex-1", step.done && steps[i + 1]?.done ? "bg-primary" : "bg-border")} />
              ) : null}
            </div>
            <div className="pb-4">
              <p className="text-title-md">
                {step.label}
                <span className="sr-only">{step.done ? ", completed" : ", not yet completed"}</span>
              </p>
              {step.detail ? <p className="text-body-md text-muted-foreground">{step.detail}</p> : null}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
