"use client";

import { Switch as SwitchPrimitive } from "radix-ui";
import { useId } from "react";
import type { FieldControlProps } from "@/components/ui/form-field";
import { cn } from "@/lib/utils/cn";

/*
 * Building blocks for the listing wizard, live and bidding screens. They copy the layout and styles of
 * public/ybuy-list-item-prototype.html using the design tokens; no logic lives here.
 */

/** Pill buttons from the prototype (`.btn`, `.btn.pri`). */
export const pillButton = (primary = false) =>
  cn(
    "inline-flex min-h-12 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full border px-6 text-label-lg whitespace-nowrap transition-colors max-xs:px-4.5",
    "disabled:cursor-not-allowed disabled:opacity-50",
    primary
      ? "border-primary bg-primary text-primary-foreground hover:border-primary-strong hover:bg-primary-strong aria-disabled:border-input/70 aria-disabled:bg-input/70"
      : "border-border bg-card text-foreground hover:bg-surface-low",
  );

/** Small outlined pill (`.ghost`). */
export const ghostButton =
  "inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-border bg-card px-3.5 py-2 text-label-md text-primary disabled:cursor-not-allowed disabled:text-muted-foreground";

/** Text button (`.linkbtn`). */
export const linkButton =
  "inline-flex min-h-11 cursor-pointer items-center bg-transparent p-2 text-label-lg text-primary hover:underline";

export function Card({ className, children, ...props }: React.ComponentPropsWithRef<"div">) {
  return (
    <div {...props} className={cn("mb-4 rounded-lg border border-border bg-card p-5 max-xs:p-4", className)}>
      {children}
    </div>
  );
}

/** Step heading and lede. The heading takes focus after each step change. */
export function StepHeading({ title, lede, id = "step-title" }: { title: string; lede?: React.ReactNode; id?: string }) {
  return (
    <>
      <h1
        id={id}
        tabIndex={-1}
        className="mb-1.5 text-headline-lg text-foreground focus:outline-none max-xs:text-[1.5rem] max-xs:leading-[1.875rem]"
      >
        {title}
      </h1>
      {lede ? <p className="mb-6 max-w-140 text-body-lg text-muted-foreground">{lede}</p> : null}
    </>
  );
}

export function CardTitle({ className, children, ...props }: React.ComponentPropsWithRef<"h2">) {
  return (
    <h2 {...props} className={cn("mb-1 text-title-lg tracking-normal text-foreground", className)}>
      {children}
    </h2>
  );
}

export function Hint({ className, children, ...props }: React.ComponentPropsWithRef<"p">) {
  return (
    <p {...props} className={cn("text-body-md text-muted-foreground", className)}>
      {children}
    </p>
  );
}

export function ErrorText({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <p role="alert" className={cn("mt-1.5 text-body-md text-destructive", className)}>
      {children}
    </p>
  );
}

/** `.field`: 15px semibold label above the control, error below. Same wiring as FormField. */
export function Field({
  label,
  aside,
  hint,
  hintAbove = false,
  error,
  required,
  className,
  children,
}: {
  label: React.ReactNode;
  /** Right side of the label row, e.g. a character count. */
  aside?: React.ReactNode;
  hint?: React.ReactNode;
  /** Hint between the label and the control (a card title with its hint), not below the control. */
  hintAbove?: boolean;
  error?: string | undefined;
  required?: boolean;
  className?: string;
  children: (control: FieldControlProps) => React.ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div className={cn("mt-4 flex min-w-0 flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-label-lg text-foreground">
          {label}
        </label>
        {aside}
      </div>
      {hint && hintAbove ? (
        <p id={hintId} className="-mt-1 mb-1 text-body-md text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {children({
        id,
        "aria-describedby": [hintId, errorId].filter(Boolean).join(" ") || undefined,
        "aria-invalid": error ? true : undefined,
        "aria-required": required ? true : undefined,
        "data-status": undefined,
      })}
      {hint && !hintAbove ? (
        <p id={hintId} className="text-body-md text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-body-md text-destructive">
          <span className="sr-only">Error: </span>
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A labelled group (`.field` with `.lbl`) for controls that aren't a single input. */
export function Group({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mt-4 flex min-w-0 flex-col gap-1.5", className)}>
      <span className="text-label-lg text-foreground">{label}</span>
      {children}
    </div>
  );
}

/** `.sw`: title and hint on the left, the 52×32 switch on the right. role="switch" via Radix. */
export function SwitchRow({
  label,
  description,
  small = false,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  description?: React.ReactNode;
  /** Label at field size (15px) instead of card-title size (18px). */
  small?: boolean;
  checked: boolean;
  onCheckedChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="flex min-w-0 flex-col">
        <label
          htmlFor={id}
          className={cn("cursor-pointer text-foreground", small ? "text-label-lg" : "mb-1 text-title-lg tracking-normal")}
        >
          {label}
        </label>
        {description ? (
          <p id={`${id}-desc`} className="text-body-md text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      <SwitchPrimitive.Root
        id={id}
        aria-describedby={description ? `${id}-desc` : undefined}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className="relative mt-0.5 h-8 w-13 shrink-0 cursor-pointer rounded-full bg-input/55 transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60 data-[state=checked]:bg-primary"
      >
        <SwitchPrimitive.Thumb className="block size-6.5 translate-x-0.75 rounded-full bg-white shadow-thumb transition-transform duration-200 data-[state=checked]:translate-x-5.75" />
      </SwitchPrimitive.Root>
    </div>
  );
}

/** `.summary`: the green banner with a check. */
export function Summary({ children }: { children: React.ReactNode }) {
  return (
    <div
      aria-live="polite"
      className="flex items-start gap-3 rounded-md bg-selected px-4 py-3.5 text-label-lg leading-[1.375rem] font-normal text-foreground"
    >
      <span
        aria-hidden="true"
        className="mt-px grid size-6 shrink-0 place-items-center rounded-full bg-primary text-label-md text-primary-foreground"
      >
        ✓
      </span>
      <span>{children}</span>
    </div>
  );
}

/** `.note`: a mint info line. */
export function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex gap-3 rounded-md bg-selected px-4 py-3.5 text-label-lg leading-[1.375rem] font-normal text-primary-strong">
      <span aria-hidden="true">ⓘ</span>
      <span>{children}</span>
    </p>
  );
}

/** `.slots`: time windows as small grey pills. */
export function Slots({ label, items, empty }: { label: string; items: string[]; empty: string }) {
  return (
    <ul aria-label={label} className="mt-2 flex flex-wrap gap-1.5">
      {items.length ? (
        items.map((w) => (
          <li key={w} className="rounded-full bg-surface-low px-2.5 py-1 text-label-md font-normal text-foreground">
            {w}
          </li>
        ))
      ) : (
        <li className="text-body-md text-muted-foreground">{empty}</li>
      )}
    </ul>
  );
}

/** `details.more`. */
export function More({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="mt-4 border-t border-border pt-3">
      <summary className="flex min-h-8 cursor-pointer items-center text-label-lg text-primary">{summary}</summary>
      {children}
    </details>
  );
}

/** Range slider (`input[type=range]`). */
export const rangeInput = "h-8 w-full cursor-pointer accent-primary";

/**
 * − [ n ] + with a typed value: whole numbers from `min` to `max`, step 1. Used for discounts (%)
 * and quantity. Typing clamps on blur; the buttons disable at the limits.
 */
export function NumberStepper({
  label,
  value,
  onChange,
  min,
  max,
  suffix,
  disabled,
  invalid,
}: {
  label: string;
  value: number;
  onChange: (n: number) => void;
  min: number;
  max: number;
  suffix?: string;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const btn =
    "grid h-11 w-10 cursor-pointer place-items-center text-title-md text-muted-foreground hover:bg-surface-low disabled:cursor-not-allowed disabled:opacity-35";
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <div
      role="group"
      aria-label={label}
      className={cn(
        "inline-flex shrink-0 items-center overflow-hidden rounded-md border border-input/60 bg-card focus-within:border-primary focus-within:ring-3 focus-within:ring-primary/15",
        invalid && "border-destructive",
      )}
    >
      <button type="button" className={btn} aria-label={`Lower ${label}`} disabled={disabled || value <= min} onClick={() => onChange(clamp(value - 1))}>
        −
      </button>
      <span className="relative flex items-center">
        <input
          inputMode="numeric"
          aria-label={label}
          value={String(value)}
          disabled={disabled}
          maxLength={String(max).length}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const digits = e.target.value.replace(/\D/g, "");
            onChange(digits === "" ? min : clamp(Number(digits)));
          }}
          className={cn(
            "h-11 w-14 bg-transparent text-center text-label-lg tabular-nums text-foreground outline-none",
            suffix && "pr-4",
          )}
        />
        {suffix ? (
          <span aria-hidden="true" className="pointer-events-none absolute right-2 text-label-lg text-muted-foreground">
            {suffix}
          </span>
        ) : null}
      </span>
      <button type="button" className={btn} aria-label={`Raise ${label}`} disabled={disabled || value >= max} onClick={() => onChange(clamp(value + 1))}>
        +
      </button>
    </div>
  );
}
