"use client";

import { CircleCheck } from "lucide-react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { createContext, useContext, useRef } from "react";
import { cn } from "@/lib/utils/cn";

const ARROW_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);

/**
 * Workaround: radix-ui 1.8 (radio-group 1.5) moves roving focus asynchronously and only selects
 * the newly focused item if the arrow key is *still held* (its flag resets on keyup). Quick key
 * presses (and Playwright) therefore move focus without selecting, which breaks the WAI-ARIA radio
 * pattern. We remember "last input was an arrow key" until the next focus/pointer/other key, and
 * select the item that receives focus. Covered by e2e "radio cards move with arrow keys".
 */
const ArrowKeyContext = createContext<React.RefObject<boolean> | null>(null);

export function RadioCardGroup({
  className,
  onKeyDownCapture,
  onPointerDownCapture,
  ...props
}: React.ComponentPropsWithRef<typeof RadioGroupPrimitive.Root>) {
  const arrowPressed = useRef(false);
  return (
    <ArrowKeyContext.Provider value={arrowPressed}>
      <RadioGroupPrimitive.Root
        className={cn("grid gap-3", className)}
        onKeyDownCapture={(e) => {
          arrowPressed.current = ARROW_KEYS.has(e.key);
          onKeyDownCapture?.(e);
        }}
        onPointerDownCapture={(e) => {
          arrowPressed.current = false;
          onPointerDownCapture?.(e);
        }}
        {...props}
      />
    </ArrowKeyContext.Provider>
  );
}

type RadioCardProps = Omit<
  React.ComponentPropsWithRef<typeof RadioGroupPrimitive.Item>,
  "children"
> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Right-aligned meta, e.g. a server-formatted price ("+$3.50"). */
  meta?: React.ReactNode;
  icon?: React.ReactNode;
  /** Shown instead of meta when the option is unavailable, e.g. "Full". */
  unavailableLabel?: string;
};

/**
 * Selectable card. Selected state = sage tint + 2px primary border + check icon (never colour
 * alone). Arrow keys move between options (Radix roving focus).
 */
export function RadioCard({
  title,
  description,
  meta,
  icon,
  unavailableLabel,
  className,
  disabled,
  onFocus,
  ...props
}: RadioCardProps) {
  const arrowPressed = useContext(ArrowKeyContext);
  return (
    <RadioGroupPrimitive.Item
      disabled={disabled}
      onFocus={(e) => {
        onFocus?.(e);
        if (arrowPressed?.current) {
          arrowPressed.current = false;
          if (e.currentTarget.getAttribute("aria-checked") !== "true") e.currentTarget.click();
        }
      }}
      aria-disabled={disabled || undefined}
      className={cn(
        // ring (box-shadow) instead of border so the 1px → 2px selected edge causes no layout shift
        "group flex h-full min-h-11 w-full flex-col gap-1 rounded-lg bg-card p-4 text-left ring-1 ring-border transition-[background-color,box-shadow] duration-150 ring-inset hover:ring-primary",
        "data-[state=checked]:bg-selected data-[state=checked]:ring-2 data-[state=checked]:ring-primary",
        "disabled:cursor-not-allowed disabled:bg-surface-low disabled:hover:ring-border",
        className,
      )}
      {...props}
    >
      <span className="flex w-full items-center gap-3">
        {icon ? (
          <span
            aria-hidden="true"
            className="text-primary group-disabled:text-muted-foreground [&_svg]:size-6"
          >
            {icon}
          </span>
        ) : null}
        <span className="min-w-0 flex-1 text-title-md text-foreground group-disabled:text-muted-foreground">
          {title}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {meta && !disabled ? (
            <span className="text-price-md text-foreground tabular-nums">{meta}</span>
          ) : null}
          <span
            aria-hidden="true"
            className="flex size-6 items-center justify-center rounded-full border-2 border-input group-data-[state=checked]:border-0 group-disabled:border-border"
          >
            <RadioGroupPrimitive.Indicator>
              <CircleCheck className="size-6 fill-primary text-primary-foreground" />
            </RadioGroupPrimitive.Indicator>
          </span>
        </span>
      </span>
      {disabled && unavailableLabel ? (
        <span className={cn("text-body-md text-pretty text-muted-foreground", icon && "pl-9")}>
          {unavailableLabel}
        </span>
      ) : description ? (
        <span className={cn("text-body-md text-pretty text-muted-foreground", icon && "pl-9")}>
          {description}
        </span>
      ) : null}
    </RadioGroupPrimitive.Item>
  );
}
