"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { WizardFooter } from "@/components/owner/step-shell";
import { rangesToDays } from "@/components/owner/blocked-calendar";
import { publishWizard } from "@/components/owner/wizard-client";
import { Card, Note, StepHeading, pillButton } from "@/components/owner/wizard-ui";
import { Banner } from "@/components/ui/banner";
import {
  errorMessage,
  type StepError,
  type WizardConfig,
  type WizardData,
  type WizardStepId,
} from "@/lib/api/schemas/owner-listing";
import { daysText, mergeRanges, rangeLabel } from "@/lib/listing/window";
import { formatMoney, formatDailyRate } from "@/lib/search/format";

const STEP_OF_SECTION: Record<string, WizardStepId> = {
  basics: "basics",
  photos: "photos",
  pricing: "pricing",
  availability: "availability",
  handoff: "handoff",
};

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
    <div className="grid grid-cols-1 items-start gap-x-3 gap-y-1 border-t border-border py-3.5 first:border-t-0 first:pt-0 split:grid-cols-[130px_1fr]">
      <dt className="text-body-md text-muted-foreground split:pt-px">{title}</dt>
      <dd className="m-0 flex min-w-0 items-start justify-between gap-3 text-label-lg leading-[1.375rem] font-normal text-foreground">
        <span className="min-w-0">{children}</span>
        <button
          type="button"
          onClick={() => onEdit(step)}
          className="min-h-8 shrink-0 cursor-pointer text-label-lg text-primary hover:underline"
        >
          Edit<span className="sr-only"> {title}</span>
        </button>
      </dd>
    </div>
  );
}

const Sub = ({ children }: { children: React.ReactNode }) => (
  <span className="block text-body-md text-muted-foreground">{children}</span>
);

/** Step 6: check everything, then publish. Publishing never waits for payout setup. */
export function StepReview({
  data,
  config,
  onEdit,
  back,
}: {
  data: WizardData;
  config: WizardConfig;
  connectResult: "complete" | "pending" | null;
  onEdit: (s: WizardStepId) => void;
  back: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StepError | null>(null);
  const live = data.status !== "draft";
  const payoutsReady = config.payouts.detailsSubmitted && config.payouts.payoutsEnabled;

  const category = config.categories.find((c) => c.id === data.categoryId)?.name;
  const p = data.pricing;
  const w = data.window;
  const h = data.handoff;
  const firstDay = w?.weekdays[0];
  const blockedDays = rangesToDays(data.blocked).size;
  const hours = mergeRanges(
    data.pickupHours.filter((x) => x.weekday === firstDay).map((x) => ({ open: x.open, close: x.close })),
  );

  async function publish() {
    setBusy(true);
    setError(null);
    const res = await publishWizard(data.id);
    if (res.ok) {
      // The live screen takes over (confetti, Live / In review, what's next); keep the button busy meanwhile.
      router.push(`/owner/listings/${data.id}/live?new=1`);
      return;
    }
    setBusy(false);
    setError(res.error);
  }

  if (live) {
    return (
      <div className="animate-enter">
        <StepHeading
          title={data.status === "pending_review" ? "We're taking a quick look" : "This listing is live"}
          lede="Changes you save here apply to new bookings."
        />
        <div className="flex flex-wrap gap-3">
          <Link href={`/owner/listings/${data.id}/live`} className={pillButton(true)}>
            What&apos;s next
          </Link>
          <Link href="/owner" className={pillButton()}>
            Go to owner dashboard
          </Link>
        </div>
      </div>
    );
  }

  const missing = Array.isArray(error?.detail?.missing) ? (error.detail.missing as string[]) : [];
  return (
    <div className="animate-enter">
      <StepHeading title="Check and publish" lede="Make sure everything looks right. You can change any of this later." />

      {data.reviewNote ? (
        <div className="mb-4">
          <Banner tone="warning" title="Changes requested" description={data.reviewNote} />
        </div>
      ) : null}
      {error ? (
        <div className="mb-4">
        <Banner
          tone="error"
          title={error.message || errorMessage(error.error)}
          description={
            missing.length > 0 ? (
              <span>
                Finish:{" "}
                {missing.map((m, i) => (
                  <span key={m}>
                    {i > 0 ? ", " : ""}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => onEdit(STEP_OF_SECTION[m] ?? "basics")}
                    >
                      {m}
                    </button>
                  </span>
                ))}
              </span>
            ) : undefined
          }
        />
        </div>
      ) : null}

      <Card>
      <dl className="m-0">
        <Row title="Photos" step="photos" onEdit={onEdit}>
          {data.photos.length} photo{data.photos.length === 1 ? "" : "s"}
        </Row>
        <Row title="Title" step="basics" onEdit={onEdit}>
          {data.title || "—"}
        </Row>
        <Row title="Category" step="basics" onEdit={onEdit}>
          {category ?? "—"}
        </Row>
        <Row title="Price" step="pricing" onEdit={onEdit}>
          {p ? (
            <>
              {formatDailyRate(p.dailyRateCents)}
              {p.quantity > 1 ? `, ${p.quantity} units` : ""}
              {p.weeklyDiscountBps > 0 || p.monthlyDiscountBps > 0 ? (
                <Sub>
                  {p.weeklyDiscountBps / 100}% off {config.pricing.weeklyMinDays}+ days, {p.monthlyDiscountBps / 100}% off{" "}
                  {config.pricing.monthlyMinDays} days
                </Sub>
              ) : null}
            </>
          ) : (
            "—"
          )}
        </Row>
        <Row title="Availability" step="availability" onEdit={onEdit}>
          {w ? (
            <>
              {fmt(w.opensOn)} – {fmt(w.closesOn)}
              <Sub>
                {daysText(w.weekdays).replace(/^./, (c) => c.toUpperCase())}, {w.noticeDays === 0 ? "same-day" : `${w.noticeDays}-day`} notice
                {blockedDays ? `, ${blockedDays} day${blockedDays === 1 ? "" : "s"} blocked` : ""}
              </Sub>
            </>
          ) : (
            "—"
          )}
        </Row>
        <Row title="Pickup" step="handoff" onEdit={onEdit}>
          {h ? (
            <>
              {[h.street, h.city, [h.state, h.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ") || h.area}
              <Sub>{hours.length ? hours.map(rangeLabel).join(", ") : "No hours set"}</Sub>
            </>
          ) : (
            "—"
          )}
        </Row>
        <Row title="Delivery" step="handoff" onEdit={onEdit}>
          {h?.deliveryEnabled && h.deliveryFeeCents != null ? (
            <>
              {formatMoney(h.deliveryFeeCents)} for both trips, up to {h.radiusMiles} miles
              {h.installationOffered && h.installationFeeCents != null ? (
                <Sub>Setup help {formatMoney(h.installationFeeCents)}</Sub>
              ) : null}
            </>
          ) : (
            "Not offered"
          )}
        </Row>
      </dl>
      </Card>

      {!payoutsReady ? (
        <Note>
          To get paid, you&apos;ll add your bank details. Do it now or after your first booking. Your earnings wait safely
          until you do.
        </Note>
      ) : null}

      <WizardFooter onBack={back} continueLabel="Publish listing" busy={busy} onContinue={() => void publish()} />
    </div>
  );
}
