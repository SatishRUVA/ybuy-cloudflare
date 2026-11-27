import type { ComponentPropsWithRef } from "react";
import { cn } from "@/lib/utils/cn";

/** Field boundary uses --color-input (≥3:1) per audit I12. */
export const fieldClasses =
  "w-full rounded-md border border-input bg-card px-3.5 text-body-lg text-foreground transition-colors placeholder:text-muted-foreground hover:border-foreground focus-visible:border-primary disabled:cursor-not-allowed disabled:bg-surface-low disabled:opacity-60 aria-invalid:border-2 aria-invalid:border-destructive data-[status=success]:border-2 data-[status=success]:border-success data-[status=warning]:border-2 data-[status=warning]:border-warning";

export function Input({ className, type = "text", ...props }: ComponentPropsWithRef<"input">) {
  return <input type={type} className={cn(fieldClasses, "min-h-12", className)} {...props} />;
}
