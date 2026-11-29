"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { ListingActions } from "@/components/owner/listing-actions";
import { StepAvailability } from "@/components/owner/step-availability";
import { StepBasics } from "@/components/owner/step-basics";
import { ListingPreview, type PreviewState } from "@/components/owner/listing-preview";
import { StepHandoff } from "@/components/owner/step-handoff";
import { StepPhotos } from "@/components/owner/step-photos";
import { StepPricing } from "@/components/owner/step-pricing";
import { StepReview } from "@/components/owner/step-review";
import { saveWizardStep } from "@/components/owner/wizard-client";
import type { PreviewPatch, StepProps } from "@/components/owner/step-shell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Stepper, type Step } from "@/components/ui/stepper";
import {
  WIZARD_STEPS,
  type SaveStepId,
  type StepError,
  type WizardConfig,
  type WizardData,
  type WizardStepId,
} from "@/lib/api/schemas/owner-listing";

const LABELS: Record<WizardStepId, string> = {
  photos: "Photos",
  basics: "Details",
  pricing: "Price",
  availability: "Availability",
  handoff: "Handoff",
  review: "Review",
};

const FORMS = {
  basics: StepBasics,
  photos: StepPhotos,
  pricing: StepPricing,
  availability: StepAvailability,
  handoff: StepHandoff,
} satisfies Record<SaveStepId, React.ComponentType<StepProps>>;

/** Plain-language names of what the edit locks currently freeze. */
function lockedFields(l: WizardData["locks"]): string[] {
  const out: string[] = [];
  if (l.quantityLocked) out.push(`quantity below ${l.minQuantity}`);
  if (l.itemValueLocked) out.push("item value");
  if (l.deliveryLocked) out.push("turning off delivery");
  if (l.installationLocked) out.push("turning off installation");
  if (l.lockedRanges.length > 0) out.push("booked dates");
  if (l.auctionLocked) out.push("auction details");
  return out.length > 0 ? out : ["nothing else"];
}

/**
 * Owner listing wizard (screens 07–07d). The server owns all data: each Save & continue posts the
 * step, then navigates so the page reloads the saved listing (fresh `updatedAt` for stale checks).
 */
export function WizardView({
  data,
  config,
  initialStep,
  connectResult,
}: {
  data: WizardData;
  config: WizardConfig;
  initialStep: WizardStepId;
  connectResult: "complete" | "pending" | null;
}) {
  const router = useRouter();
  const [navigating, startNav] = useTransition();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<StepError | null>(null);
  const step = initialStep;
  const [previewState, setPreviewState] = useState<PreviewState>(() => ({
    coverUrl: data.photos[0]?.url ?? null,
    title: data.title,
    categoryName: config.categories.find((c) => c.id === data.categoryId)?.name ?? null,
    area: data.handoff?.area ?? "",
    dailyRateCents: data.pricing?.dailyRateCents ?? 0,
    weeklyBps: data.pricing?.weeklyDiscountBps ?? 0,
    monthlyBps: data.pricing?.monthlyDiscountBps ?? 0,
    windowDays: data.window
      ? Math.round((Date.parse(data.window.closesOn) - Date.parse(data.window.opensOn)) / 86_400_000) + 1
      : null,
    opensOn: data.window && data.window.opensOn > new Date().toISOString().slice(0, 10) ? data.window.opensOn : null,
    delivery: data.handoff?.deliveryEnabled ?? false,
  }));
  const [previewOpen, setPreviewOpen] = useState(false);
  const preview = useCallback((patch: PreviewPatch) => {
    setPreviewState((cur) => {
      const next = { ...cur, ...patch };
      return (Object.keys(patch) as (keyof PreviewState)[]).every((k) => cur[k] === next[k]) ? cur : next;
    });
  }, []);
  const index = WIZARD_STEPS.indexOf(step);
  const href = (s: WizardStepId) => `/owner/listings/${data.id}/edit?step=${s}`;
  const goTo = (s: WizardStepId) => startNav(() => router.push(href(s)));

  // Move focus to the step heading after each step change (keyboard and screen-reader users).
  useEffect(() => {
    document.getElementById("step-title")?.focus();
  }, [step]);

  const steps: Step[] = WIZARD_STEPS.map((s, i) => ({
    label: LABELS[s],
    href: href(s),
    status: i === index ? "current" : i < data.wizardStep - 1 || i < index ? "complete" : "upcoming",
  }));

  const back = () => goTo(WIZARD_STEPS[Math.max(index - 1, 0)] ?? "photos");

  async function save(which: SaveStepId, input: object): Promise<boolean> {
    setSaving(true);
    setError(null);
    const res = await saveWizardStep(data.id, which, input);
    if (!res.ok) {
      setSaving(false);
      setError(res.error);
      return false;
    }
    goTo(WIZARD_STEPS[index + 1] ?? "review");
    setSaving(false);
    return true;
  }

  const Form = step === "review" ? null : FORMS[step];
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6" aria-busy={navigating || undefined}>
      <h1 className="text-headline-md text-foreground">List an item</h1>
      <p className="text-label-lg text-muted-foreground" aria-live="polite">
        Step {index + 1} of {WIZARD_STEPS.length}: {LABELS[step]}
      </p>
      <Stepper steps={steps} label="Listing steps" />
      {connectResult === "complete" ? (
        <Banner tone="success" title="Payouts are set up" />
      ) : null}
      {data.locks.upcomingBookings > 0 || data.locks.auctionLocked ? (
        <Banner
          tone="info"
          title={
            data.locks.upcomingBookings > 0
              ? "This listing has upcoming bookings"
              : "This listing has an open auction"
          }
          description={`Locked so existing ${data.locks.upcomingBookings > 0 ? "bookings" : "bids"} stay valid: ${lockedFields(data.locks).join(", ")}. Price changes apply to new bookings only.`}
        />
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div key={`${step}-${data.updatedAt}`}>
        {Form ? (
          <Form
            data={data}
            config={config}
            error={error}
            saving={saving || navigating}
            save={save}
            back={back}
            preview={preview}
          />
        ) : (
          <StepReview
            data={data}
            config={config}
            connectResult={connectResult}
            onEdit={goTo}
            back={back}
          />
        )}
      </div>
        <aside aria-label="Listing preview" className="flex flex-col gap-3 lg:sticky lg:top-24 lg:self-start">
          <Button
            type="button"
            variant="secondary"
            className="lg:hidden"
            aria-expanded={previewOpen}
            onClick={() => setPreviewOpen((o) => !o)}
          >
            {previewOpen ? "Close preview" : "Preview"}
          </Button>
          <div className={previewOpen ? "block" : "hidden lg:block"}>
            <ListingPreview
              state={previewState}
              weeklyMinDays={config.pricing.weeklyMinDays}
              monthlyMinDays={config.pricing.monthlyMinDays}
            />
          </div>
        </aside>
      </div>
      <ListingActions data={data} />
    </div>
  );
}
