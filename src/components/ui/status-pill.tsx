import { cva, type VariantProps } from "class-variance-authority";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils/cn";

const pillVariants = cva(
  "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-label-sm whitespace-nowrap [&_svg]:size-4",
  {
    variants: {
      tone: {
        neutral: "border border-border bg-card text-muted-foreground",
        info: "bg-selected text-selected-foreground",
        success: "bg-success-container text-success-foreground",
        warning: "bg-warning-container text-warning-foreground",
        error: "bg-destructive-container text-destructive-foreground",
        strong: "bg-foreground text-white",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

type StatusPillProps = VariantProps<typeof pillVariants> & {
  /** Required: status is never conveyed by colour alone. */
  icon: LucideIcon;
  children: React.ReactNode;
  className?: string;
};

export function StatusPill({ tone, icon: Icon, children, className }: StatusPillProps) {
  return (
    <span className={cn(pillVariants({ tone }), className)}>
      <Icon aria-hidden="true" />
      {children}
    </span>
  );
}
