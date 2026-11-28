"use client";

import type { ComponentPropsWithRef, ReactNode } from "react";
import { useState } from "react";
import { cn } from "@/lib/utils/cn";

/** Field boundary uses --color-input (≥3:1) per audit I12. 1px border, 150ms transitions. */
export const fieldClasses =
  "w-full rounded-md border border-input bg-card px-3.5 text-body-lg text-foreground transition-[border-color,box-shadow,background-color] duration-150 placeholder:text-muted-foreground/70 hover:border-foreground focus-visible:border-primary focus-visible:shadow-[0_0_0_3px_color-mix(in_srgb,var(--color-primary)_18%,transparent)] disabled:cursor-not-allowed disabled:bg-surface-low disabled:opacity-60 aria-invalid:border-2 aria-invalid:border-destructive data-[status=success]:border-2 data-[status=success]:border-success data-[status=warning]:border-2 data-[status=warning]:border-warning";

type InputProps = ComponentPropsWithRef<"input"> & {
  /** Decorative icon inside the field, left. */
  leadingIcon?: ReactNode;
  /** Icon or small control inside the field, right. */
  trailingIcon?: ReactNode;
  /** Shows "n / max" below when maxLength is set. */
  showCount?: boolean;
};

export function Input({
  className,
  type = "text",
  leadingIcon,
  trailingIcon,
  showCount,
  ...props
}: InputProps) {
  const [length, setLength] = useState(String(props.value ?? props.defaultValue ?? "").length);
  const count =
    showCount && props.maxLength ? (
      <span className="mt-1 block text-right text-label-sm text-muted-foreground tabular-nums">
        {typeof props.value === "string" ? props.value.length : length} / {props.maxLength}
      </span>
    ) : null;
  const onChange: InputProps["onChange"] = (e) => {
    setLength(e.target.value.length);
    props.onChange?.(e);
  };
  if (!leadingIcon && !trailingIcon) {
    return (
      <>
        <input
          type={type}
          className={cn(fieldClasses, "min-h-12", className)}
          {...props}
          onChange={onChange}
        />
        {count}
      </>
    );
  }
  return (
    <div className="w-full">
      <div className="relative">
        {leadingIcon ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-muted-foreground [&_svg]:size-5"
          >
            {leadingIcon}
          </span>
        ) : null}
        <input
          type={type}
          className={cn(
            fieldClasses,
            "min-h-12",
            leadingIcon && "pl-11",
            trailingIcon && "pr-11",
            className,
          )}
          {...props}
          onChange={onChange}
        />
        {trailingIcon ? (
          <span className="absolute inset-y-0 right-3.5 flex items-center text-muted-foreground [&_svg]:size-5">
            {trailingIcon}
          </span>
        ) : null}
      </div>
      {count}
    </div>
  );
}
