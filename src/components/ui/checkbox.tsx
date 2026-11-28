"use client";

import { Check } from "lucide-react";
import { Checkbox as CheckboxPrimitive } from "radix-ui";
import { useId } from "react";
import { cn } from "@/lib/utils/cn";

type CheckboxFieldProps = Omit<
  React.ComponentPropsWithRef<typeof CheckboxPrimitive.Root>,
  "children"
> & {
  label: React.ReactNode;
  description?: React.ReactNode;
};

/** Checkbox with its label; the whole row is a ≥44px target. */
export function CheckboxField({ label, description, className, id, ...props }: CheckboxFieldProps) {
  const autoId = useId();
  const controlId = id ?? autoId;
  const descId = description ? `${controlId}-desc` : undefined;
  return (
    <div className={cn("flex min-h-11 items-start gap-3 py-2.5", className)}>
      <CheckboxPrimitive.Root
        id={controlId}
        aria-describedby={descId}
        className="relative mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-sm border-2 border-input bg-card transition-colors duration-150 after:absolute after:-inset-2.5 after:content-[''] hover:border-primary data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground"
        {...props}
      >
        <CheckboxPrimitive.Indicator className="data-[state=checked]:animate-enter">
          <Check aria-hidden="true" className="size-4.5" strokeWidth={3} />
        </CheckboxPrimitive.Indicator>
      </CheckboxPrimitive.Root>
      <div className="flex flex-col">
        <label htmlFor={controlId} className="text-body-lg text-foreground">
          {label}
        </label>
        {description ? (
          <p id={descId} className="text-body-md text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
    </div>
  );
}
