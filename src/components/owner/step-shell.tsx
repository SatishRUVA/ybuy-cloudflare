"use client";

import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/banner";
import type {
  SaveStepId,
  StepError,
  WizardConfig,
  WizardData,
} from "@/lib/api/schemas/owner-listing";
import { limitHint } from "@/components/owner/wizard-client";
import { formatCents } from "@/lib/search/format";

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
  continueLabel = "Save & continue",
  children,
}: {
  title: string;
  description?: string;
  error: StepError | null;
  saving: boolean;
  onBack?: () => void;
  onSubmit: () => void;
  continueLabel?: string;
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
        <Banner
          tone="error"
          title={error.message}
          description={limitHint(error.detail, formatCents) || undefined}
        />
      ) : null}
      {children}
      <div className="fixed inset-x-0 bottom-0 z-40 flex gap-3 border-t border-border bg-card px-4 pt-3 pb-safe-3 shadow-sheet lg:static lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
        {onBack ? (
          <Button type="button" variant="secondary" onClick={onBack} disabled={saving}>
            Back
          </Button>
        ) : null}
        <Button type="submit" loading={saving} className="flex-1 lg:flex-none">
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
};
