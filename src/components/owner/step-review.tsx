"use client";

import { CircleCheck, PartyPopper } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { PayoutSetupButton } from "@/components/owner/payout-setup";
import { publishWizard } from "@/components/owner/wizard-client";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import {
  errorMessage,
  type PublishResult,
  type StepError,
  type WizardConfig,
  type WizardData,
  type WizardStepId,
} from "@/lib/api/schemas/owner-listing";
import { formatCents, formatDailyRate } from "@/lib/search/format";

const STEP_OF_SECTION: Record<string, WizardStepId> = {
  basics: "basics",
  photos: "photos",
  pricing: "pricing",
  handoff: "handoff",
};

function Section({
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
    <section
      aria-label={title}
      className="flex items-start justify-between gap-4 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <h3 className="text-title-md text-foreground">{title}</h3>
        <div className="text-body-md text-muted-foreground">{children}</div>
      </div>
      <Button type="button" variant="link" onClick={() => onEdit(step)}>
        Edit<span className="sr-only"> {title}</span>
      </Button>
    </section>
  );
}

/** Step 7 (07d): summary, payout banner, tier outcome copy, publish. */
export function StepReview({
  data,
  config,
  connectResult,
  onEdit,
  back,
}: {
  data: WizardData;
  config: WizardConfig;
  connectResult: "complete" | "pending" | null;
  onEdit: (s: WizardStepId) => void;
  back: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<StepError | null>(null);
  const [result, setResult] = useState<PublishResult | null>(null);
  const [payoutsReady, setPayoutsReady] = useState(
    config.payouts.detailsSubmitted && config.payouts.payoutsEnabled,
  );
  const live = data.status !== "draft";

  const tier = config.valueTiers.find(
    (t) =>
      data.itemValueCents >= t.minValueCents &&
      (t.maxValueCents == null || data.itemValueCents < t.maxValueCents),
  );
  const category = config.categories.find((c) => c.id === data.categoryId)?.name;
  const p = data.pricing;
  const h = data.handoff;

  async function publish() {
    setBusy(true);
    setError(null);
    const res = await publishWizard(data.id);
    setBusy(false);
    if (res.ok) {
      setResult(res.value);
      return;
    }
    if (res.error.error === "connect_required") setPayoutsReady(false);
    setError(res.error);
  }

  if (result || live) {
    const status = result?.status ?? data.status;
    const review = status === "pending_review";
    return (
      <div className="flex flex-col items-start gap-4 rounded-xl border border-border bg-card p-6">
        {review ? <CircleCheck aria-hidden="true" className="size-10 text-primary" /> : <PartyPopper aria-hidden="true" className="size-10 text-primary" />}
        <h2 id="step-title" tabIndex={-1} className="text-headline-sm text-foreground">
          {review ? "Sent for review" : status === "published" ? "Your listing is live" : "Listing saved"}
        </h2>
        <p className="text-body-lg text-muted-foreground">
          {review
            ? `${tier?.label ?? "Your item's value"} means we review this listing before it goes live. We'll email you when it's decided.`
            : "Neighbors can find and book it now."}
        </p>
        <div className="flex flex-col gap-3 sm:flex-row">
          {status === "published" ? (
            <Button asChild>
              <Link href={`/listings/${data.id}`}>View listing</Link>
            </Button>
          ) : null}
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
          Review & publish
        </h2>
        <p className="text-body-md text-muted-foreground">Check everything before it goes live.</p>
      </header>

      {data.reviewNote ? (
        <Banner tone="warning" title="Changes requested" description={data.reviewNote} />
      ) : null}
      {connectResult === "pending" && !payoutsReady ? (
        <Banner tone="warning" title="Payout setup isn't finished yet" />
      ) : null}
      {!payoutsReady ? (
        <Banner
          tone="warning"
          title="Set up payouts to publish"
          description="Your draft is saved. Finish Stripe payout setup, then come back and publish."
          action={<PayoutSetupButton label="Set up payouts" variant="secondary" />}
        />
      ) : null}
      {tier ? (
        <Banner
          tone={tier.outcome === "publish" ? "success" : tier.outcome === "review" ? "info" : "error"}
          title={
            tier.outcome === "publish"
              ? "Ready to publish"
              : tier.outcome === "review"
                ? "This listing needs review"
                : "This value can't be listed"
          }
          description={`Estimated item value is ${formatCents(data.itemValueCents)} (${tier.label.toLowerCase()}).`}
        />
      ) : null}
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

      <Section title="Item" step="basics" onEdit={onEdit}>
        <p className="text-foreground">{data.title || "Untitled"}</p>
        <p>{[category, formatCents(data.itemValueCents)].filter(Boolean).join(" · ")}</p>
      </Section>
      <Section title="Photos" step="photos" onEdit={onEdit}>
        {data.photos.length} photo{data.photos.length === 1 ? "" : "s"}
      </Section>
      <Section title="Pricing" step="pricing" onEdit={onEdit}>
        {p
          ? `${formatDailyRate(p.dailyRateCents)} · ${p.quantity} unit${p.quantity === 1 ? "" : "s"}${
              p.tiers.length ? ` · ${p.tiers.length} discount${p.tiers.length === 1 ? "" : "s"}` : ""
            }`
          : "Not set"}
      </Section>
      <Section title="Availability" step="availability" onEdit={onEdit}>
        {data.blocked.length ? `${data.blocked.length} blocked range${data.blocked.length === 1 ? "" : "s"}` : "Open every day"}
      </Section>
      <Section title="Handoff" step="handoff" onEdit={onEdit}>
        {h
          ? [
              h.area,
              "Pickup free",
              h.deliveryEnabled && h.tripFeeCents != null ? `Delivery ${formatCents(h.tripFeeCents)}` : null,
              h.installationOffered && h.installationFeeCents != null
                ? `Setup ${formatCents(h.installationFeeCents)}`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")
          : "Not set"}
      </Section>
      <Section title="Live bidding" step="bidding" onEdit={onEdit}>
        {data.biddingEnabled && data.auction
          ? `Starts at ${formatDailyRate(data.auction.startingPriceCents)}`
          : "Off"}
      </Section>

      <div className="fixed inset-x-0 bottom-0 z-40 flex gap-3 border-t border-border bg-card px-4 pt-3 pb-safe-3 shadow-sheet lg:static lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
        <Button type="button" variant="secondary" onClick={back} disabled={busy}>
          Back
        </Button>
        <Button
          type="button"
          loading={busy}
          disabled={!payoutsReady || tier?.outcome === "reject"}
          onClick={() => void publish()}
          className="flex-1 lg:flex-none"
        >
          Publish listing
        </Button>
      </div>
      <div aria-hidden="true" className="h-20 lg:hidden" />
    </div>
  );
}
