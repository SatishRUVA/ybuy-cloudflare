"use client";

import { rangesToDays } from "@/components/owner/blocked-calendar";
import { Card } from "@/components/owner/wizard-ui";
import type { WizardConfig, WizardData, WizardStepId } from "@/lib/api/schemas/owner-listing";
import { daysText } from "@/lib/listing/window";
import { formatDailyRate } from "@/lib/search/format";

const fmt = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function Row({
  title,
  step,
  onEdit,
  children,
}: {
  title: string;
  step: WizardStepId;
  onEdit: (s: WizardStepId) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline gap-3 border-t border-border py-3 first:border-t-0 first:pt-0">
      <dt className="w-24 shrink-0 text-label-md font-normal text-muted-foreground">{title}</dt>
      <dd className="m-0 min-w-0 flex-1 text-body-md text-foreground">{children}</dd>
      <button
        type="button"
        onClick={() => onEdit(step)}
        className="min-h-8 shrink-0 cursor-pointer text-label-lg text-primary hover:underline"
      >
        Edit<span className="sr-only"> {title}</span>
      </button>
    </div>
  );
}

/**
 * The saved Item and Price screens at a glance on the last screen, each with an Edit link back.
 * Pickup details are the form right above, so they aren't repeated here.
 */
export function PublishSummary({
  data,
  config,
  onEdit,
}: {
  data: WizardData;
  config: WizardConfig;
  onEdit: (s: WizardStepId) => void;
}) {
  const category = config.categories.find((c) => c.id === data.categoryId)?.name;
  const p = data.pricing;
  const w = data.window;
  const blocked = rangesToDays(data.blocked).size;
  const payoutsReady = config.payouts.detailsSubmitted && config.payouts.payoutsEnabled;
  return (
    <Card>
      <h2 className="mb-3 text-title-lg tracking-normal text-foreground">Review</h2>
      <dl className="m-0">
        <Row title="Item" step="photos" onEdit={onEdit}>
          {data.title || "—"}
          {category ? <span className="text-muted-foreground"> · {category}</span> : null}
          <span className="block text-muted-foreground">
            {data.photos.length} photo{data.photos.length === 1 ? "" : "s"}
          </span>
        </Row>
        <Row title="Price" step="pricing" onEdit={onEdit}>
          {p ? (
            <>
              {formatDailyRate(p.dailyRateCents)}
              {p.quantity > 1 ? `, ${p.quantity} units` : ""}
              {p.weeklyDiscountBps > 0 || p.monthlyDiscountBps > 0 ? (
                <span className="block text-muted-foreground">
                  {p.weeklyDiscountBps / 100}% off weekly, {p.monthlyDiscountBps / 100}% off monthly
                </span>
              ) : null}
            </>
          ) : (
            "—"
          )}
        </Row>
        <Row title="Booking" step="pricing" onEdit={onEdit}>
          {data.bookingMode === "request" ? "Approve each request" : "Instant book"}
        </Row>
        <Row title="Dates" step="availability" onEdit={onEdit}>
          {w ? (
            <>
              {fmt(w.opensOn)} – {fmt(w.closesOn)}
              <span className="block text-muted-foreground">
                {daysText(w.weekdays).replace(/^./, (c) => c.toUpperCase())},{" "}
                {w.noticeDays === 0 ? "same-day" : `${w.noticeDays}-day`} notice
                {blocked ? `, ${blocked} day${blocked === 1 ? "" : "s"} blocked` : ""}
              </span>
            </>
          ) : (
            "—"
          )}
        </Row>
      </dl>
      {!payoutsReady && data.status === "draft" ? (
        <p className="mt-3 rounded-md bg-selected px-4 py-3 text-body-md text-primary-strong">
          To get paid, add your bank details now or after your first booking. Earnings wait safely until you do.
        </p>
      ) : null}
    </Card>
  );
}
