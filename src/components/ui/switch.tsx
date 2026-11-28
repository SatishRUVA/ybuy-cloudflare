"use client";

import { Check } from "lucide-react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { useId } from "react";
import { cn } from "@/lib/utils/cn";

type SwitchFieldProps = Omit<
  React.ComponentPropsWithRef<typeof SwitchPrimitive.Root>,
  "children"
> & {
  label: React.ReactNode;
  description?: React.ReactNode;
};

/**
 * Toggle with role="switch" (Radix). State is shown by thumb position AND a check mark in the
 * thumb, not by colour alone. The label is clickable; the row is ≥44px tall.
 */
export function SwitchField({ label, description, className, id, ...props }: SwitchFieldProps) {
  const autoId = useId();
  const controlId = id ?? autoId;
  const descId = description ? `${controlId}-desc` : undefined;
  return (
    <div className={cn("flex min-h-11 items-center justify-between gap-4 py-2", className)}>
      <div className="flex flex-col">
        <label htmlFor={controlId} className="text-title-md text-foreground">
          {label}
        </label>
        {description ? (
          <p id={descId} className="text-body-md text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      <SwitchPrimitive.Root
        id={controlId}
        aria-describedby={descId}
        className="group relative inline-flex h-8 w-14 shrink-0 items-center rounded-full border-2 border-input bg-surface-high transition-colors duration-200 after:absolute after:-inset-2 after:content-[''] data-[state=checked]:border-primary data-[state=checked]:bg-primary"
        {...props}
      >
        <SwitchPrimitive.Thumb className="flex size-6 translate-x-0.5 items-center justify-center rounded-full bg-card shadow-card transition-transform duration-200 data-[state=checked]:translate-x-6.5">
          <Check
            aria-hidden="true"
            strokeWidth={3}
            className="size-3.5 text-primary opacity-0 transition-opacity group-data-[state=checked]:opacity-100"
          />
        </SwitchPrimitive.Thumb>
      </SwitchPrimitive.Root>
    </div>
  );
}
