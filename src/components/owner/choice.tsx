"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/utils/cn";

export type ChoiceOption<T extends string | number> = {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
};

const GROUP = {
  segment: "inline-flex flex-wrap gap-1 rounded-md bg-surface-low p-1",
  card: "mt-3 grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-2.5",
  chip: "flex flex-wrap gap-2",
  tile: "mt-3 grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-2.5",
} as const;

const ITEM = {
  segment:
    "min-h-11 rounded-sm px-4 py-2.5 text-label-lg font-medium text-muted-foreground aria-pressed:bg-card aria-pressed:font-semibold aria-pressed:text-foreground aria-pressed:shadow-segment",
  card: "relative rounded-md border border-border bg-card px-4 py-3.5 text-left aria-pressed:border-primary aria-pressed:bg-selected aria-pressed:shadow-[inset_0_0_0_1px_var(--color-primary)]",
  chip: "min-h-11 min-w-13 rounded-full border border-border bg-card px-3.5 py-2 text-label-lg font-medium text-foreground aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground",
  tile: "flex min-h-19 flex-col justify-center gap-1.5 rounded-md border border-border bg-card px-3 py-3.5 text-left text-body-md font-semibold text-foreground aria-pressed:border-primary aria-pressed:bg-selected aria-pressed:shadow-[inset_0_0_0_1px_var(--color-primary)]",
} as const;

/**
 * Pick one (or, with `multiple`, several) of a few options, styled like the listing prototype:
 * `segment` (`.seg`), `card` (`.opt`, with a check box when `multiple`), `chip` (`.chip`) and
 * `tile` (`.tile`). Buttons with aria-pressed, so the state is announced.
 */
export function Choice<T extends string | number>({
  label,
  options,
  value,
  onChange,
  multiple = false,
  variant = "segment",
  className,
}: {
  label: string;
  options: ChoiceOption<T>[];
  value: T | readonly T[] | null;
  onChange: (next: T) => void;
  multiple?: boolean;
  variant?: keyof typeof GROUP;
  className?: string;
}) {
  const selected = (v: T) => (Array.isArray(value) ? (value as readonly T[]).includes(v) : value === v);
  return (
    <div role="group" aria-label={label} className={cn(GROUP[variant], className)}>
      {options.map((o) => {
        const on = selected(o.value);
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            className={cn(
              "cursor-pointer transition-[background-color,border-color,box-shadow,color] duration-150 disabled:cursor-not-allowed disabled:opacity-50",
              ITEM[variant],
              variant === "card" && multiple && "pr-11",
            )}
          >
            {variant === "card" ? (
              <>
                <strong className="block text-label-lg text-foreground">{o.label}</strong>
                {o.description ? (
                  <small className="mt-0.5 block text-label-md leading-[1.125rem] font-normal text-muted-foreground">
                    {o.description}
                  </small>
                ) : null}
                {multiple ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "absolute top-3.5 right-3.5 grid size-5 place-items-center rounded-[6px] border-2",
                      on ? "border-primary bg-primary text-primary-foreground" : "border-input/60 bg-card",
                    )}
                  >
                    {on ? <Check strokeWidth={3} className="size-3.5" /> : null}
                  </span>
                ) : null}
              </>
            ) : (
              o.label
            )}
          </button>
        );
      })}
    </div>
  );
}
