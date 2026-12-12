import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";
import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils/cn";
import { Spinner } from "./spinner";

/**
 * Button sizes consolidate the five heights found in Stitch (audit I1/I2):
 * sm 44px (minimum tap target), md 48px, lg 52px (primary / sticky CTA).
 */
export const buttonVariants = cva(
  "inline-flex min-w-11 shrink-0 items-center justify-center gap-2 rounded-md whitespace-nowrap transition-[background-color,border-color,color,transform,box-shadow] duration-150 select-none active:scale-[0.96] motion-reduce:active:scale-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary relative disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:size-5 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-primary text-primary-foreground hover:bg-primary-strong active:bg-primary-strong/90",
        accent: "bg-accent-fill text-accent-fill-foreground hover:bg-accent-fill/90 active:brightness-95",
        secondary:
          "border border-border bg-card text-foreground hover:border-primary hover:text-primary active:bg-surface-low",
        tonal: "bg-selected text-selected-foreground hover:bg-surface-highest",
        ghost: "text-muted-foreground hover:bg-surface-low hover:text-foreground",
        destructive: "bg-destructive-foreground text-white hover:bg-destructive-foreground/90 active:brightness-95",
        link: "h-auto min-h-11 px-0 text-primary underline-offset-4 hover:underline",
      },
      size: {
        sm: "min-h-11 px-3.5 text-label-md",
        md: "min-h-12 px-4 text-label-lg",
        lg: "min-h-13 px-5 text-label-lg",
      },
    },
    compoundVariants: [{ variant: "link", className: "px-0" }],
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = ComponentPropsWithRef<"button"> &
  VariantProps<typeof buttonVariants> & {
    /** Render the child element (e.g. a Next <Link>) with button styling. */
    asChild?: boolean;
    /** Shows a spinner, sets aria-busy and blocks interaction. */
    loading?: boolean;
  };

export function Button({
  className,
  variant,
  size,
  asChild = false,
  loading = false,
  disabled,
  children,
  type,
  ...props
}: ButtonProps) {
  const classes = cn(buttonVariants({ variant, size }), className);
  if (asChild) {
    return (
      <Slot.Root className={classes} {...props}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <button
      type={type ?? "button"}
      className={classes}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? (
        <>
          {/* Spinner overlays the label so the button keeps its width while loading. */}
          <Spinner label="Loading" className="absolute inset-0 items-center justify-center" />
          <span className="inline-flex items-center gap-2 opacity-0">
            {children}
          </span>
        </>
      ) : (
        children
      )}
    </button>
  );
}
