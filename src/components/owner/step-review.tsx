"use client";

import { Info } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { publishWizard } from "@/components/owner/wizard-client";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import {
  errorMessage,
  type StepError,
  type WizardConfig,
  type WizardData,
  type WizardStepId,
} from "@/lib/api/schemas/owner-listing";
import { daysText, mergeRanges, rangeLabel } from "@/lib/listing/window";
import { formatCents, formatDailyRate } from "@/lib/search/format";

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
    <div className="flex flex-col gap-0.5 border-b border-border py-3 last:border-0">
      <dt className="text-label-md text-muted-foreground">{title}</dt>
      <dd className="flex items-start justify-between gap-4 text-body-md text-foreground">
        <span className="min-w-0">{children}</span>
        <Button type="button" variant="link" onClick={() => onEdit(step)}>
          Edit<span className="sr-only"> {title}</span>
        </Button>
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
      <div className="flex flex-col items-start gap-4 rounded-xl border border-border bg-card p-6">
        <h2 id="step-title" tabIndex={-1} className="text-headline-sm text-foreground">
          {data.status === "pending_review" ? "We're taking a quick look" : "This listing is live"}
        </h2>
        <p className="text-body-lg text-muted-foreground">Changes you save here apply to new bookings.</p>
        <div className="flex flex-col gap-3 sm:flex-row">
          <Button asChild>
            <Link href={`/owner/listings/${data.id}/live`}>What&apos;s next</Link>
          </Button>
          <Button asChild variant="secondary">
            <Link href="/owner">Go to owner dashboard</Link>
          </Button>
        </div>
      </div>
    );
  }

  const missing = Array.isArray(error?.detail?.missing) ? (error.detail.missing as string[]) : [];
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 id="step-title" tabIndex={-1} className="text-headline-sm text-foreground">
          Check and publish
        </h2>
        <p className="text-body-md text-muted-foreground">
          Make sure everything looks right. You can change any of this later.
        </p>
      </header>

      {data.reviewNote ? <Banner tone="warning" title="Changes requested" description={data.reviewNote} /> : null}
      {error ? (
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
      ) : null}

      <dl className="rounded-xl border border-border bg-card px-4">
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
                {daysText(w.weekdays)}, {w.noticeDays === 0 ? "same-day" : `${w.noticeDays}-day`} notice
                {data.blocked.length ? `, ${data.blocked.length} blocked range${data.blocked.length === 1 ? "" : "s"}` : ""}
              </Sub>
            </>
          ) : (
            "—"
          )}
        </Row>
        <Row title="Pickup" step="handoff" onEdit={onEdit}>
          {h ? (
            <>
              {[h.street, h.city].filter(Boolean).join(", ") || h.area}
              <Sub>{hours.length ? hours.map(rangeLabel).join(", ") : "No hours set"}</Sub>
            </>
          ) : (
            "—"
          )}
        </Row>
        <Row title="Delivery" step="handoff" onEdit={onEdit}>
          {h?.deliveryEnabled && h.deliveryFeeCents != null ? (
            <>
              {formatCents(h.deliveryFeeCents)} for both trips, up to {h.radiusMiles} miles
              {h.installationOffered && h.installationFeeCents != null ? (
                <Sub>Setup help {formatCents(h.installationFeeCents)}</Sub>
              ) : null}
            </>
          ) : (
            "Not offered"
          )}
        </Row>
      </dl>

      {!payoutsReady ? (
        <p className="flex items-start gap-2 rounded-xl bg-surface-low px-4 py-3 text-body-md text-foreground">
          <Info aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-primary" />
          To get paid, you&apos;ll add your bank details. Do it now or after your first booking. Your earnings wait safely
          until you do.
        </p>
      ) : null}

      <div className="fixed inset-x-0 bottom-0 z-40 flex gap-3 border-t border-border bg-card px-4 pt-3 pb-safe-3 shadow-sheet lg:static lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
        <Button type="button" variant="secondary" onClick={back} disabled={busy}>
          Back
        </Button>
        <Button type="button" loading={busy} onClick={() => void publish()} className="flex-1 lg:flex-none">
          Publish listing
        </Button>
      </div>
      <div aria-hidden="true" className="h-20 lg:hidden" />
    </div>
  );
}
