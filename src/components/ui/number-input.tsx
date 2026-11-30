"use client";

import type { ComponentPropsWithRef, ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { fieldClasses } from "./input";

type NumberInputProps = Omit<ComponentPropsWithRef<"input">, "type" | "value" | "onChange" | "inputMode"> & {
  value: string;
  /** Receives the cleaned text: digits only, or digits with one "." and up to `decimals` places. */
  onValueChange: (value: string) => void;
  /** "integer" for counts, ZIP codes and percents; "money" for dollar amounts (2 decimals). */
  kind?: "integer" | "money";
  /** Shown inside the field on the left, e.g. "$". */
  prefix?: ReactNode;
  /** Shown inside the field on the right, e.g. "% off" or "units". */
  suffix?: ReactNode;
};

/** Keeps only what the field allows. Letters, signs and extra dots never reach state. */
export function cleanNumber(raw: string, kind: "integer" | "money"): string {
  if (kind === "integer") return raw.replace(/\D/g, "");
  const s = raw.replace(/[^\d.]/g, "");
  const dot = s.indexOf(".");
  if (dot === -1) return s;
  return s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, "").slice(0, 2);
}

/**
 * Text field for numbers: no browser spinner arrows, no letters, numeric keypad on phones.
 * Use it instead of <Input type="number"> everywhere.
 */
export function NumberInput({
  value,
  onValueChange,
  kind = "integer",
  prefix,
  suffix,
  className,
  ...props
}: NumberInputProps) {
  return (
    <div className="relative w-full">
      {prefix ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-body-lg text-muted-foreground"
        >
          {prefix}
        </span>
      ) : null}
      <input
        {...props}
        type="text"
        inputMode={kind === "money" ? "decimal" : "numeric"}
        pattern={kind === "money" ? "[0-9]*([.][0-9]{0,2})?" : "[0-9]*"}
        autoComplete={props.autoComplete ?? "off"}
        value={value}
        onChange={(e) => onValueChange(cleanNumber(e.target.value, kind))}
        className={cn(
          fieldClasses,
          "min-h-12 tabular-nums",
          prefix && "pl-8",
          suffix && "pr-20",
          className,
        )}
      />
      {suffix ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-body-md text-muted-foreground"
        >
          {suffix}
        </span>
      ) : null}
    </div>
  );
}
