"use client";

import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/banner";
import type {
  SaveStepId,
  StepError,
  WizardConfig,
  WizardData,
} from "@/lib/api/schemas/owner-listing";

/**
 * One wizard step: heading, fields, and Back / Save & continue (sticky below lg). The server's
 * rejection shows in a banner; field-level messages come from `fieldError`.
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
  children,
}: {
  title: string;
  description?: string;
  error: StepError | null;
  saving: boolean;
  onBack?: () => void;
  onSubmit: () => void;
  continueLabel?: string;
  /** What is still missing, shown next to Continue (the button stays pressable to reveal errors). */
  why?: string;
  children: React.ReactNode;
}) {
  return (
    <form
      noValidate
      aria-labelledby="step-title"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      className="flex flex-col gap-6"
    >
      <header className="flex flex-col gap-1">
        <h2 id="step-title" tabIndex={-1} className="text-headline-sm text-foreground">
          {title}
        </h2>
        {description ? <p className="text-body-md text-muted-foreground">{description}</p> : null}
      </header>
      {error ? (
        <Banner tone="error" title={error.message} />
      ) : null}
      {children}
      {why ? (
        <p aria-live="polite" className="text-body-md text-muted-foreground sm:hidden">
          {why}
        </p>
      ) : null}
      <div className="fixed inset-x-0 bottom-0 z-40 flex gap-3 border-t border-border bg-card px-4 pt-3 pb-safe-3 shadow-sheet lg:static lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
        {onBack ? (
          <Button type="button" variant="secondary" onClick={onBack} disabled={saving}>
            Back
          </Button>
        ) : null}
        <p aria-live="polite" className="hidden min-w-0 flex-1 self-center text-body-md text-muted-foreground sm:block">
          {why}
        </p>
        {/* Stays pressable while something is missing, so a Continue attempt can show the inline errors. */}
        <Button
          type="submit"
          loading={saving}
          aria-disabled={why ? true : undefined}
          className="flex-1 sm:flex-none aria-disabled:pointer-events-auto"
        >
          {continueLabel}
        </Button>
      </div>
      <div aria-hidden="true" className="h-20 lg:hidden" />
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
  windowDays: number;
  opensOn: string | null;
  delivery: boolean;
}>;
