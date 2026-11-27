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
      className={cn(
        // ring (box-shadow) instead of border so the 1px → 2px selected edge causes no layout shift
        "group flex min-h-11 w-full items-start gap-3 rounded-lg bg-card p-4 text-left ring-1 ring-border transition-colors ring-inset hover:ring-primary",
        "data-[state=checked]:bg-selected data-[state=checked]:ring-2 data-[state=checked]:ring-primary",
        "disabled:cursor-not-allowed disabled:bg-surface-low disabled:hover:ring-border",
        className,
      )}
      {...props}
    >
      {icon ? (
        <span
          aria-hidden="true"
          className="mt-0.5 text-primary group-disabled:text-muted-foreground [&_svg]:size-6"
        >
          {icon}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-title-md text-foreground group-disabled:text-muted-foreground">
          {title}
        </span>
        {description ? (
          <span className="text-body-md text-muted-foreground">{description}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {disabled && unavailableLabel ? (
          <span className="text-label-md text-muted-foreground">{unavailableLabel}</span>
        ) : meta ? (
          <span className="text-price-md text-foreground tabular-nums">{meta}</span>
        ) : null}
        <span
          aria-hidden="true"
          className="flex size-6 items-center justify-center rounded-full border-2 border-input group-data-[state=checked]:border-0"
        >
          <RadioGroupPrimitive.Indicator>
            <CircleCheck className="size-6 fill-primary text-primary-foreground" />
          </RadioGroupPrimitive.Indicator>
        </span>
      </span>
    </RadioGroupPrimitive.Item>
  );
}
