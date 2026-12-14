"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { SuccessCheck } from "./success-check";

const bannerVariants = cva("flex gap-3 text-body-md", {
  variants: {
    tone: {
      success: "border-success/30 bg-success-container text-success-foreground",
      warning: "border-warning/40 bg-warning-container text-warning-foreground",
      error: "border-destructive/30 bg-destructive-container text-destructive-foreground",
      info: "border-border bg-card text-foreground",
    },
    layout: {
      /** Card inside page content. */
      inline: "items-start rounded-lg border p-4 sm:items-center",
      /** Full-width strip under the header. */
      global: "items-center border-b px-4 py-3 md:px-8",
    },
  },
  defaultVariants: { tone: "info", layout: "inline" },
});

const icons: Record<NonNullable<VariantProps<typeof bannerVariants>["tone"]>, LucideIcon> = {
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
  info: Info,
};

const toneLabel = { success: "Success", warning: "Warning", error: "Error", info: "Info" } as const;

type BannerProps = VariantProps<typeof bannerVariants> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  /** Action button/link (rendered on the right on wide screens, below on mobile). */
  action?: React.ReactNode;
  icon?: LucideIcon;
  onDismiss?: () => void;
  className?: string;
};

/**
 * Feedback banner (screen 14). Errors use role="alert" so they are announced immediately;
 * other tones use role="status". The tone is also spoken ("Warning: …") so it never relies on colour.
 */
export function Banner({
  tone = "info",
  layout = "inline",
  title,
  description,
  action,
  icon,
  onDismiss,
  className,
}: BannerProps) {
  const t = tone ?? "info";
  const Icon = icon ?? icons[t];
  return (
    <div
      role={t === "error" ? "alert" : "status"}
      className={cn(bannerVariants({ tone, layout }), className)}
    >
      {t === "success" && !icon ? (
        <SuccessCheck className="mt-0.5 size-5 shrink-0 sm:mt-0" />
      ) : (
        <Icon aria-hidden="true" className="mt-0.5 size-5 shrink-0 sm:mt-0" />
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-title-md">
            <span className="sr-only">{toneLabel[t]}:</span> {title}
          </p>
          {description ? <div className="text-body-md">{description}</div> : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="-my-2 -mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-surface-low/60"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      ) : null}
    </div>
  );
}
