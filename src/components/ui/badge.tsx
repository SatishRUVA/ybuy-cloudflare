import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

type BadgeProps = {
  children: ReactNode;
  variant?: "default" | "secondary" | "outline";
  className?: string;
};

/** Compact status label for dense staff tables. */
export function Badge({ children, variant = "default", className }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex min-h-6 items-center rounded-full px-2 text-label-sm",
        variant === "default" && "bg-primary text-primary-foreground",
        variant === "secondary" && "bg-surface-low text-muted-foreground",
        variant === "outline" && "border border-border text-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}
