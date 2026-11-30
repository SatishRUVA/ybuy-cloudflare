"use client";

import type { ComponentPropsWithRef } from "react";
import { useState } from "react";
import { cn } from "@/lib/utils/cn";
import { fieldClasses } from "./input";

export function Textarea({
  className,
  rows = 4,
  onChange,
  hideCount = false,
  ...props
}: ComponentPropsWithRef<"textarea"> & {
  /** The caller shows its own "n/max" count. */
  hideCount?: boolean;
}) {
  const [length, setLength] = useState(String(props.value ?? props.defaultValue ?? "").length);
  const area = (
    <textarea
      rows={rows}
      className={cn(fieldClasses, "py-3", className)}
      {...props}
      onChange={(e) => {
        setLength(e.target.value.length);
        onChange?.(e);
      }}
    />
  );
  if (!props.maxLength || hideCount) return area;
  const shown = typeof props.value === "string" ? props.value.length : length;
  return (
    <div className="w-full">
      {area}
      <span className="mt-1 block text-right text-label-sm text-muted-foreground tabular-nums">
        {shown} / {props.maxLength}
      </span>
    </div>
  );
}
