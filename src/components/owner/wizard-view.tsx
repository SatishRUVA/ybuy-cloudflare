"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useTransition } from "react";
import { ListingActions } from "@/components/owner/listing-actions";
import { StepAvailability } from "@/components/owner/step-availability";
import { StepBasics } from "@/components/owner/step-basics";
import type { PreviewState } from "@/components/owner/listing-preview";
import { WizardFrame, previewFromData } from "@/components/owner/wizard-frame";
import { StepHandoff } from "@/components/owner/step-handoff";
import { StepPhotos } from "@/components/owner/step-photos";
import { StepPricing } from "@/components/owner/step-pricing";
import { StepReview } from "@/components/owner/step-review";
import { saveWizardStep } from "@/components/owner/wizard-client";
import type { PreviewPatch, StepProps } from "@/components/owner/step-shell";
import { Banner } from "@/components/ui/banner";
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
  const [previewState, setPreviewState] = useState<PreviewState>(() =>
    previewFromData(data, config, new Date().toISOString().slice(0, 10)),
  );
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
    <div aria-busy={navigating || undefined}>
      <WizardFrame
        progress={{ step: index + 1, total: WIZARD_STEPS.length, label: LABELS[step] }}
        preview={previewState}
        previewNote="Updates as you go."
        config={config}
      >
        {connectResult === "complete" ? (
          <div className="mb-4">
            <Banner tone="success" title="Payouts are set up" />
          </div>
        ) : null}
        {data.locks.upcomingBookings > 0 || data.locks.auctionLocked ? (
          <div className="mb-4">
            <Banner
              tone="info"
              title={
                data.locks.upcomingBookings > 0
                  ? "This listing has upcoming bookings"
                  : "This listing has an open auction"
              }
              description={`Locked so existing ${data.locks.upcomingBookings > 0 ? "bookings" : "bids"} stay valid: ${lockedFields(data.locks).join(", ")}. Price changes apply to new bookings only.`}
            />
          </div>
        ) : null}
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
            <StepReview data={data} config={config} connectResult={connectResult} onEdit={goTo} back={back} />
          )}
        </div>
        <div className="mt-8">
          <ListingActions data={data} />
        </div>
      </WizardFrame>
    </div>
  );
}
