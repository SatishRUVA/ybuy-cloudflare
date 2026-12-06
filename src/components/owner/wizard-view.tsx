"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { ListingActions } from "@/components/owner/listing-actions";
import { StepAvailability } from "@/components/owner/step-availability";
import type { PreviewState } from "@/components/owner/listing-preview";
import { WizardFrame, previewFromData } from "@/components/owner/wizard-frame";
import { StepHandoff } from "@/components/owner/step-handoff";
import { StepItem } from "@/components/owner/step-item";
import { StepPricing } from "@/components/owner/step-pricing";
import { PublishSummary } from "@/components/owner/publish-summary";
import { publishWizard, saveWizardStep } from "@/components/owner/wizard-client";
import { EmbeddedStep, WizardFooter, type PreviewPatch, type StepProps } from "@/components/owner/step-shell";
import { StepHeading } from "@/components/owner/wizard-ui";
import { Banner } from "@/components/ui/banner";
import {
  errorMessage,
  type SaveStepId,
  type StepError,
  type WizardConfig,
  type WizardData,
  type WizardStepId,
} from "@/lib/api/schemas/owner-listing";

/**
 * Three screens, each made of one or more saved steps. URLs keep the step ids (?step=photos…), so
 * links and errors that name a step still land on the screen that holds it.
 */
export const SCREENS = [
  { id: "item", label: "Item", steps: ["photos", "basics"], url: "photos" },
  { id: "price", label: "Price", steps: ["pricing", "availability"], url: "pricing" },
  { id: "pickup", label: "Pickup", steps: ["handoff", "review"], url: "handoff" },
] as const satisfies readonly { id: string; label: string; steps: readonly WizardStepId[]; url: WizardStepId }[];

const HEADINGS = {
  item: { title: "What are you listing?", lede: "Add photos. We'll write the listing for you." },
  price: { title: "Price and availability", lede: "Renters pay a service fee on top. You keep the full price." },
  pickup: { title: "Pickup and review", lede: "Renters see your neighborhood. The address is shared after booking." },
} as const;

export const screenOf = (step: WizardStepId) =>
  Math.max(
    0,
    SCREENS.findIndex((s) => (s.steps as readonly WizardStepId[]).includes(step)),
  );

/** Plain-language names of what the edit locks currently freeze. */
function lockedFields(l: WizardData["locks"]): string[] {
  const out: string[] = [];
  if (l.quantityLocked) out.push(`quantity below ${l.minQuantity}`);
  if (l.itemValueLocked) out.push("item value");
  if (l.deliveryLocked) out.push("turning off delivery");
  if (l.installationLocked) out.push("turning off setup assistance");
  if (l.lockedRanges.length > 0) out.push("booked dates");
  if (l.auctionLocked) out.push("auction details");
  return out.length > 0 ? out : ["nothing else"];
}

type Pending = { step: SaveStepId; input: Record<string, unknown> };

/**
 * Owner listing wizard: Item → Price → Pickup. Each screen shows its steps' fields together. Continue
 * submits every form on the screen (each validates itself and shows its own errors), then saves the
 * steps in order, passing each save's `updatedAt` to the next so stale-write checks still hold.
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
  const screen = screenOf(initialStep);
  const current = SCREENS[screen] ?? SCREENS[0];
  const draft = data.status === "draft";
  const last = screen === SCREENS.length - 1;
  const body = useRef<HTMLDivElement>(null);
  const pending = useRef<Pending[]>([]);
  const updatedAt = useRef(data.updatedAt);

  const [previewState, setPreviewState] = useState<PreviewState>(() =>
    previewFromData(data, config, new Date().toISOString().slice(0, 10)),
  );
  const preview = useCallback((patch: PreviewPatch) => {
    setPreviewState((cur) => {
      const next = { ...cur, ...patch };
      return (Object.keys(patch) as (keyof PreviewState)[]).every((k) => cur[k] === next[k]) ? cur : next;
    });
  }, []);

  const goTo = useCallback(
    (s: WizardStepId) => startNav(() => router.push(`/owner/listings/${data.id}/edit?step=${s}`)),
    [router, data.id],
  );
  const goScreen = (i: number) => goTo(SCREENS[i]?.url ?? "photos");

  // Move focus to the screen heading after each change (keyboard and screen-reader users).
  useEffect(() => {
    document.getElementById("step-title")?.focus();
  }, [screen]);

  // Embedded steps hand their input here instead of posting it.
  const collect = useCallback(async (step: SaveStepId, input: object) => {
    pending.current.push({ step, input: input as Record<string, unknown> });
    return true;
  }, []);

  const saveBookingMode = useCallback(
    async (mode: "instant" | "request") => {
      if (draft) return true;
      if (!data.pricing) return false;
      const result = await saveWizardStep(data.id, "pricing", {
        ...data.pricing,
        bookingMode: mode,
        expectedUpdatedAt: updatedAt.current,
      });
      if (!result.ok) {
        setError(result.error);
        return false;
      }
      updatedAt.current = result.value.updatedAt || updatedAt.current;
      return true;
    },
    [data.id, data.pricing, draft],
  );

  async function next() {
    if (saving) return;
    setError(null);
    pending.current = [];
    const forms = Array.from(body.current?.querySelectorAll<HTMLFormElement>("form[data-embedded-step]") ?? []);
    // Each form validates on submit; one that isn't ready shows its errors and hands nothing over.
    for (const f of forms) f.requestSubmit();
    const expected = forms.reduce((n, f) => n + Number(f.dataset.saves ?? 1), 0);
    if (pending.current.length < expected) {
      requestAnimationFrame(() => {
        const bad = body.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
        bad?.scrollIntoView?.({ block: "center", behavior: "smooth" });
        if (bad?.matches("input, textarea, select, button")) bad.focus({ preventScroll: true });
      });
      return;
    }

    setSaving(true);
    let stamp = updatedAt.current;
    for (const p of pending.current) {
      const res = await saveWizardStep(data.id, p.step, { ...p.input, expectedUpdatedAt: stamp });
      if (!res.ok) {
        setSaving(false);
        setError(res.error);
        return;
      }
      stamp = res.value.updatedAt || stamp;
      updatedAt.current = stamp;
    }

    if (!last) {
      goScreen(screen + 1);
      setSaving(false);
      return;
    }
    if (!draft) {
      startNav(() => router.push(`/owner/listings/${data.id}/live`));
      return;
    }
    const pub = await publishWizard(data.id);
    if (pub.ok) {
      // The live screen takes over; keep the button busy meanwhile.
      router.push(`/owner/listings/${data.id}/live?new=1`);
      return;
    }
    setSaving(false);
    setError(pub.error);
  }

  const stepProps: StepProps = {
    data,
    config,
    error,
    saving: saving || navigating,
    save: collect,
    saveBookingMode,
    back: () => goScreen(Math.max(screen - 1, 0)),
    preview,
  };
  const missing = Array.isArray(error?.detail?.missing) ? (error.detail.missing as string[]) : [];
  const heading = HEADINGS[current.id];

  return (
    <div aria-busy={navigating || undefined}>
      <WizardFrame
        screens={SCREENS.map((s) => s.label)}
        screen={screen}
        onScreen={(i) => (i < screen ? goScreen(i) : undefined)}
        preview={previewState}
        previewNote="Updates as you go."
        config={config}
      >
        <StepHeading title={heading.title} lede={heading.lede} />
        {connectResult === "complete" ? (
          <div className="mb-4">
            <Banner tone="success" title="Payouts are set up" />
          </div>
        ) : null}
        {data.reviewNote && last ? (
          <div className="mb-4">
            <Banner tone="warning" title="Changes requested" description={data.reviewNote} />
          </div>
        ) : null}
        {data.locks.upcomingBookings > 0 || data.locks.auctionLocked ? (
          <div className="mb-4">
            <Banner
              tone="info"
              title={
                data.locks.upcomingBookings > 0 ? "This listing has upcoming bookings" : "This listing has an open auction"
              }
              description={`Locked so existing ${data.locks.upcomingBookings > 0 ? "bookings" : "bids"} stay valid: ${lockedFields(data.locks).join(", ")}. Price changes apply to new bookings only.`}
            />
          </div>
        ) : null}
        {error ? (
          <div className="mb-4" role="alert">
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
                        <button type="button" className="underline" onClick={() => goTo(m as WizardStepId)}>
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

        <div ref={body} key={`${screen}-${data.updatedAt}`} className="animate-enter">
          <EmbeddedStep.Provider value>
            {current.id === "item" ? <StepItem {...stepProps} /> : null}
            {current.id === "price" ? (
              <>
                <StepPricing {...stepProps} />
                <StepAvailability {...stepProps} />
              </>
            ) : null}
            {current.id === "pickup" ? (
              <>
                <StepHandoff {...stepProps} />
                <PublishSummary data={data} config={config} onEdit={goTo} />
              </>
            ) : null}
          </EmbeddedStep.Provider>
        </div>

        {!draft ? (
          <div className="mt-8">
            <ListingActions data={data} />
          </div>
        ) : null}

        <WizardFooter
          onBack={screen > 0 ? stepProps.back : undefined}
          continueLabel={last ? (draft ? "Publish listing" : "Save changes") : "Continue"}
          busy={saving || navigating}
          onContinue={() => void next()}
        />
      </WizardFrame>
    </div>
  );
}
