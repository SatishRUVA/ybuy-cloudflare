"use client";

import { Check, ChevronDown } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import { cn } from "@/lib/utils/cn";
import { fieldClasses } from "./input";

export type SelectOption = { value: string; label: string; disabled?: boolean };

type SelectProps = {
  options: readonly SelectOption[];
  value?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  name?: string;
  required?: boolean;
  className?: string;
  /** FormField wiring (id, aria-*). */
  id?: string;
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  "aria-required"?: boolean | undefined;
  "data-status"?: string | undefined;
  "aria-label"?: string;
  "data-testid"?: string;
};

/**
 * Radix select with a trigger that matches Input (48px, same border/focus states), a chevron and a
 * check mark on the selected option. Keyboard: type-ahead, arrows, Home/End, Esc.
 */
export function Select({
  options,
  value,
  onValueChange,
  placeholder = "Select…",
  disabled,
  name,
  required,
  className,
  ...aria
}: SelectProps) {
  return (
    <SelectPrimitive.Root
      {...(value !== undefined ? { value } : {})}
      {...(onValueChange ? { onValueChange } : {})}
      {...(disabled !== undefined ? { disabled } : {})}
      {...(name ? { name } : {})}
      {...(required !== undefined ? { required } : {})}
    >
      <SelectPrimitive.Trigger
        className={cn(
          fieldClasses,
          "group flex min-h-12 items-center justify-between gap-2 text-left data-[placeholder]:text-muted-foreground",
          className,
        )}
        {...aria}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown
            aria-hidden="true"
            className="size-5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180"
          />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={6}
          className="z-60 max-h-72 w-(--radix-select-trigger-width) min-w-40 overflow-hidden rounded-md border border-border bg-card shadow-raised data-[state=open]:animate-enter"
        >
          <SelectPrimitive.Viewport className="p-1">
            {options.map((o) => (
              <SelectPrimitive.Item
                key={o.value}
                value={o.value}
                {...(o.disabled ? { disabled: true } : {})}
                className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-sm px-3 text-body-lg text-foreground outline-none select-none data-[disabled]:opacity-50 data-[highlighted]:bg-surface-low data-[state=checked]:text-primary"
              >
                <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator>
                  <Check aria-hidden="true" className="size-4" strokeWidth={3} />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
