import { Check } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils/cn";

export type Step = {
  label: string;
  /** Completed steps are links back; the current and upcoming steps are not. */
  href?: string;
  status: "complete" | "current" | "upcoming";
};

type StepperProps = { steps: Step[]; label: string; className?: string };

/**
 * Multi-step progress (owner listing wizard 07–07d): a thin progress bar plus a scrollable row of
 * step pills. Current step = sage tint + 2px border + aria-current="step"; complete = check icon.
 */
export function Stepper({ steps, label, className }: StepperProps) {
  const currentIndex = Math.max(
    0,
    steps.findIndex((s) => s.status === "current"),
  );
  const current = steps[currentIndex];

  return (
    <nav aria-label={label} className={cn("flex flex-col gap-4", className)}>
      <div
        role="progressbar"
        aria-label={`${label}: step ${currentIndex + 1} of ${steps.length}${current ? `, ${current.label}` : ""}`}
        aria-valuemin={1}
        aria-valuemax={steps.length}
        aria-valuenow={currentIndex + 1}
        className="flex h-1 w-full bg-surface-high"
      >
        {steps.map((step, i) => (
          <span
            key={step.label}
            aria-hidden="true"
            className={cn("h-full flex-1", i <= currentIndex ? "bg-primary" : "bg-transparent")}
          />
        ))}
      </div>
      <ol className="no-scrollbar flex gap-2 overflow-x-auto px-4 md:justify-center md:px-0">
        {steps.map((step, i) => {
          const content = (
            <>
              {step.status === "complete" ? (
                <Check aria-hidden="true" className="size-4" strokeWidth={3} />
              ) : null}
              <span>
                {i + 1}. {step.label}
              </span>
              {step.status === "complete" ? <span className="sr-only">(completed)</span> : null}
            </>
          );
          const classes = cn(
            "inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-4 text-label-md whitespace-nowrap transition-colors",
            step.status === "current" &&
              "border-2 border-primary bg-selected text-selected-foreground",
            step.status === "complete" &&
              "border border-border bg-card text-primary hover:border-primary",
            step.status === "upcoming" && "border border-border bg-card text-muted-foreground",
          );
          return (
            <li key={step.label} className="shrink-0">
              {step.status === "complete" && step.href ? (
                <Link href={step.href} className={classes}>
                  {content}
                </Link>
              ) : (
                <span
                  className={classes}
                  aria-current={step.status === "current" ? "step" : undefined}
                >
                  {content}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
