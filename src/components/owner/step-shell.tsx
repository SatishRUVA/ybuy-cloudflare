"use client";

import { createContext, useContext } from "react";
import { Banner } from "@/components/ui/banner";
import { Spinner } from "@/components/ui/spinner";
import { StepHeading, pillButton } from "@/components/owner/wizard-ui";
import type {
  SaveStepId,
  StepError,
  WizardConfig,
  WizardData,
} from "@/lib/api/schemas/owner-listing";
import { cn } from "@/lib/utils/cn";

/**
 * The prototype's fixed footer (`.foot`): Back, the reason Continue can't go on yet, Continue.
 * Continue stays pressable while a reason shows (aria-disabled), so a press can reveal the inline errors.
 */
export function WizardFooter({
  onBack,
  backLabel = "Back",
  why,
  continueLabel,
  busy,
  submit = false,
  onContinue,
  continueDisabled,
}: {
  /** Leave out on the first step: the Back button keeps its space but is hidden. */
  onBack?: () => void;
  backLabel?: string;
  why?: string | null;
  continueLabel: string;
  busy: boolean;
  /** Continue submits the surrounding form. */
  submit?: boolean;
  onContinue?: () => void;
  /** Truly unavailable (not just incomplete), e.g. bidding on an open auction. */
  continueDisabled?: boolean;
}) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-card">
      <div className="mx-auto flex max-w-wizard items-center gap-3 px-4 pt-3 pb-safe-3">
        <button
          type="button"
          onClick={onBack}
          disabled={busy}
          className={cn(pillButton(), !onBack && "invisible")}
          aria-hidden={onBack ? undefined : true}
          tabIndex={onBack ? undefined : -1}
        >
          {backLabel}
        </button>
        <span aria-live="polite" className="hidden flex-1 text-right text-body-md text-muted-foreground split:block">
          {why}
        </span>
        <button
          type={submit ? "submit" : "button"}
          onClick={onContinue}
          disabled={busy || continueDisabled}
          aria-disabled={why ? true : undefined}
          aria-busy={busy || undefined}
          className={cn(pillButton(true), "relative ml-auto")}
        >
          {busy ? <Spinner label="Saving" className="absolute inset-0 items-center justify-center" /> : null}
          <span className={busy ? "opacity-0" : undefined}>{continueLabel}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * Set by a grouped wizard screen (Item, Price, Pickup) that shows several steps on one page. An
 * embedded step renders a section heading instead of the page heading and no footer; the screen's
 * own Continue submits every embedded form and saves what they hand to `save`.
 */
export const EmbeddedStep = createContext(false);

/**
 * One wizard step: heading, fields, and the fixed footer. The server's rejection shows in a banner;
 * field-level messages come from `fieldError`.
 */
export function StepShell({
  title,
  description,
  error,
  saving,
  onBack,
  onSubmit,
  continueLabel = "Continue",
  why,
  saves = 1,
  children,
}: {
  title: string;
  description?: React.ReactNode;
  error: StepError | null;
  saving: boolean;
  onBack?: () => void;
  onSubmit: () => void;
  continueLabel?: string;
  /** What is still missing, shown next to Continue (the button stays pressable to reveal errors). */
  why?: string;
  /** How many step saves this form hands over on submit (embedded only). */
  saves?: number;
  children: React.ReactNode;
}) {
  const embedded = useContext(EmbeddedStep);
  if (embedded) {
    return (
      <form
        noValidate
        data-embedded-step
        data-saves={saves}
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit();
        }}
        className="mb-2"
      >
        {error ? (
          <div className="mb-4">
            <Banner tone="error" title={error.message} />
          </div>
        ) : null}
        {children}
      </form>
    );
  }
  return (
    <form
      noValidate
      aria-labelledby="step-title"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="animate-enter"
    >
      <StepHeading title={title} lede={description} />
      {error ? (
        <div className="mb-4">
          <Banner tone="error" title={error.message} />
        </div>
      ) : null}
      {children}
      <WizardFooter onBack={onBack} why={why} continueLabel={continueLabel} busy={saving} submit />
    </form>
  );
}

/** Field error for the codes that belong to `field`; the banner still shows the full message. */
export function fieldError(
  error: StepError | null,
  codes: readonly string[],
): string | undefined {
  return error && codes.includes(error.error) ? error.message : undefined;
}


/** What WizardView gives every step. `save` posts the step, then moves to the next one. */
export type StepProps = {
  data: WizardData;
  config: WizardConfig;
  error: StepError | null;
  saving: boolean;
  save: (step: SaveStepId, input: object) => Promise<boolean>;
  saveBookingMode?: (mode: "instant" | "request") => Promise<boolean>;
  back: () => void;
  /** Feeds the live preview card with values that aren't saved yet. */
  preview: (patch: PreviewPatch) => void;
};

export type PreviewPatch = Partial<{
  coverUrl: string | null;
  title: string;
  categoryName: string | null;
  area: string;
  dailyRateCents: number;
  weeklyBps: number;
  monthlyBps: number;
  bookingMode: "instant" | "request";
  windowDays: number;
  opensOn: string | null;
  delivery: boolean;
}>;
