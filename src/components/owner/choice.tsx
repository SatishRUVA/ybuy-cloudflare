"use client";

import { cn } from "@/lib/utils/cn";

export type ChoiceOption<T extends string | number> = {
  value: T;
  label: string;
  description?: string;
  disabled?: boolean;
};

/**
 * Pick one (or, with `multiple`, several) of a few options. Buttons with aria-pressed, so the
 * state is announced and never shown by colour alone (a check sits beside the selected label).
 * `variant="segment"` is a compact single row; `"card"` is a tile with a second line.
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
  variant?: "segment" | "card";
  className?: string;
}) {
  const selected = (v: T) => (Array.isArray(value) ? (value as readonly T[]).includes(v) : value === v);
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        variant === "card" ? "grid gap-2 sm:grid-cols-3" : "flex flex-wrap gap-2",
        className,
      )}
    >
      {options.map((o) => {
        const on = selected(o.value);
        return (
          <button
            key={String(o.value)}
            type="button"
            aria-pressed={on}
            disabled={o.disabled}
            onClick={() => onChange(o.value)}
            data-multiple={multiple || undefined}
            className={cn(
              "flex min-h-11 flex-col items-start justify-center rounded-lg border-2 px-4 py-2 text-left transition-colors",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50",
              on
                ? "border-primary bg-selected text-selected-foreground"
                : "border-border bg-card text-foreground hover:bg-surface-low",
            )}
          >
            <span className="text-label-lg">
              {on ? <span aria-hidden="true">✓ </span> : null}
              {o.label}
            </span>
            {o.description ? (
              <span className="text-body-sm text-muted-foreground">{o.description}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
