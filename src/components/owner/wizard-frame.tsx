"use client";

import Link from "next/link";
import { useState } from "react";
import { ListingPreview, type PreviewState } from "@/components/owner/listing-preview";
import { linkButton } from "@/components/owner/wizard-ui";
import type { WizardConfig, WizardData } from "@/lib/api/schemas/owner-listing";
import { cn } from "@/lib/utils/cn";

/** The preview card's starting values, from what is saved. */
export function previewFromData(data: WizardData, config: WizardConfig, today: string): PreviewState {
  return {
    coverUrl: data.photos[0]?.url ?? null,
    title: data.title,
    categoryName: config.categories.find((c) => c.id === data.categoryId)?.name ?? null,
    area: data.handoff?.area ?? "",
    dailyRateCents: data.pricing?.dailyRateCents ?? 0,
    weeklyBps: data.pricing?.weeklyDiscountBps ?? 0,
    monthlyBps: data.pricing?.monthlyDiscountBps ?? 0,
    windowDays: data.window
      ? Math.round((Date.parse(data.window.closesOn) - Date.parse(data.window.opensOn)) / 86_400_000) + 1
      : null,
    opensOn: data.window && data.window.opensOn > today ? data.window.opensOn : null,
    delivery: data.handoff?.deliveryEnabled ?? false,
    bidding: false,
  };
}

/**
 * The prototype's page frame: an optional sticky progress header, the step column, and the
 * "How renters will see it" card (sticky from 900px, a bottom sheet behind "Preview" below that).
 */
export function WizardFrame({
  progress,
  preview,
  previewNote,
  config,
  children,
}: {
  /** Step N of 6 and how far along, wizard only. */
  progress?: { step: number; total: number; label: string };
  preview: PreviewState;
  previewNote: string;
  config: WizardConfig;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const left = progress ? progress.total - progress.step : 0;
  const pct = progress ? Math.round((progress.step / progress.total) * 100) : 0;
  const text = progress
    ? `Step ${progress.step} of ${progress.total}: ${progress.label}${left ? `, about ${left} min left` : ""}`
    : "";

  return (
    <div data-wizard-frame>
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-sm">
        <div className="mx-auto flex min-h-12 max-w-wizard items-center gap-2 px-4 py-2">
          <Link href="/" className="mr-auto text-[1.25rem] font-bold tracking-[-0.02em] text-primary">
            YBuy
          </Link>
          <button
            type="button"
            className={cn(linkButton, "split:hidden")}
            aria-expanded={open}
            aria-controls="listing-preview"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Close preview" : "Preview"}
          </button>
          {progress ? (
            <Link href="/owner" className={linkButton}>
              Save and exit
            </Link>
          ) : null}
        </div>
        {progress ? (
          <div className="mx-auto flex max-w-wizard items-center gap-3 px-4 pb-3">
            <div
              role="progressbar"
              aria-label="Listing progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
              className="flex h-1.5 flex-1 overflow-hidden rounded-full bg-surface-high"
            >
              {/* One segment per step (inline widths aren't allowed); done ones fill in. */}
              {Array.from({ length: progress.total }, (_, i) => (
                <i
                  key={i}
                  className={cn(
                    "block h-full flex-1 transition-colors duration-300",
                    i < progress.step && "bg-primary",
                    i === progress.step - 1 && "rounded-r-full",
                  )}
                />
              ))}
            </div>
            <span
              aria-live="polite"
              className="text-label-md font-normal whitespace-nowrap text-muted-foreground"
            >
              {text}
            </span>
          </div>
        ) : null}
      </header>

      <div className="mx-auto grid max-w-wizard items-start px-4 pt-7 pb-36 split:grid-cols-[minmax(0,1fr)_340px] split:gap-10">
        <div className="min-w-0">{children}</div>
        <aside
          id="listing-preview"
          aria-label="Listing preview"
          className={cn(
            open
              ? "fixed inset-x-0 bottom-0 z-40 max-h-[85vh] overflow-auto rounded-t-xl bg-card px-4 pt-5 pb-24 shadow-bottom-sheet"
              : "hidden",
            "split:sticky split:inset-auto split:z-auto split:block split:max-h-none split:overflow-visible split:rounded-none split:bg-transparent split:p-0 split:shadow-none",
            "split:top-24",
          )}
        >
          <ListingPreview
            state={preview}
            note={previewNote}
            weeklyMinDays={config.pricing.weeklyMinDays}
            monthlyMinDays={config.pricing.monthlyMinDays}
          />
        </aside>
      </div>
    </div>
  );
}
