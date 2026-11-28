"use client";

import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils/cn";

type QuantityStepperProps = {
  value: number;
  onChange: (value: number) => void;
  /** Limits come from the server/config, never hardcoded here. */
  min?: number;
  max?: number;
  label: string;
  className?: string;
};

/** − / + stepper with a live value. Buttons are 44px and disable at the limits. */
export function QuantityStepper({
  value,
  onChange,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
  label,
  className,
}: QuantityStepperProps) {
  const btn =
    "inline-flex size-11 items-center justify-center rounded-full border border-border bg-card text-foreground transition-all duration-150 hover:border-primary hover:text-primary active:scale-95 disabled:pointer-events-none disabled:opacity-40";
  return (
    <div role="group" aria-label={label} className={cn("inline-flex items-center gap-3", className)}>
      <button
        type="button"
        aria-label={`Decrease ${label}`}
        className={btn}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
      >
        <Minus aria-hidden="true" className="size-4" />
      </button>
      <output aria-live="polite" className="min-w-8 text-center text-title-md tabular-nums">
        {value}
      </output>
      <button
        type="button"
        aria-label={`Increase ${label}`}
        className={btn}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        <Plus aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}
