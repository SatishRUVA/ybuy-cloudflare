"use client";

import { Check } from "lucide-react";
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
    bookingMode: data.bookingMode ?? "instant",
    windowDays: data.window
      ? Math.round((Date.parse(data.window.closesOn) - Date.parse(data.window.opensOn)) / 86_400_000) + 1
      : null,
    opensOn: data.window && data.window.opensOn > today ? data.window.opensOn : null,
    delivery: data.handoff?.deliveryEnabled ?? false,
    bidding: false,
  };
}

/**
 * The wizard's page frame: a sticky header with the three-screen stepper, the step column, and the
 * live preview (sticky from the split breakpoint, a bottom sheet behind "Preview" below that).
 * Without `screens` (bidding and live screens) the header shows only the logo and Preview.
 */
export function WizardFrame({
  screens,
  screen = 0,
  onScreen,
  preview,
  previewNote,
  config,
  children,
}: {
  screens?: string[];
  screen?: number;
  /** Earlier screens can be revisited; later ones open through Continue. */
  onScreen?: (i: number) => void;
  preview: PreviewState;
  previewNote: string;
  config: WizardConfig;
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div data-wizard-frame>
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur-sm">
        <div className="mx-auto flex min-h-16 max-w-wizard items-center gap-1 px-4 py-2 xs:gap-3">
          <Link href="/" className="text-[1.25rem] font-bold tracking-[-0.02em] text-primary">
            YBuy
          </Link>
          {screens ? (
            <nav aria-label="Progress" className="mx-auto">
              <ol className="flex items-center gap-1 xs:gap-1.5">
                {screens.map((label, i) => {
                  const done = i < screen;
                  const on = i === screen;
                  return (
                    <li key={label} className="flex items-center gap-1 xs:gap-1.5">
                      {i > 0 ? <span aria-hidden="true" className="h-px w-2.5 bg-border xs:w-5 split:w-7" /> : null}
                      <button
                        type="button"
                        disabled={!done}
                        aria-current={on ? "step" : undefined}
                        onClick={() => onScreen?.(i)}
                        className={cn(
                          "flex min-h-10 items-center gap-2 rounded-full px-1.5 text-label-lg disabled:cursor-default",
                          done ? "cursor-pointer text-foreground hover:bg-surface-low" : on ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            "grid size-6 place-items-center rounded-full border text-label-sm tabular-nums",
                            done && "border-primary bg-primary text-primary-foreground",
                            on && "border-foreground bg-foreground text-background",
                            !done && !on && "border-border",
                          )}
                        >
                          {done ? <Check className="size-3.5" strokeWidth={3} /> : i + 1}
                        </span>
                        <span className={cn(!on && "sr-only split:not-sr-only")}>
                          {label}
                          {done ? <span className="sr-only"> (done)</span> : null}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </nav>
          ) : (
            <span className="mr-auto" />
          )}
          <button
            type="button"
            className={cn(linkButton, "px-1.5 split:hidden")}
            aria-expanded={open}
            aria-controls="listing-preview"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Close preview" : "Preview"}
          </button>
          {screens ? (
            <Link href="/owner" className={cn(linkButton, "px-1.5 text-muted-foreground")}>
              Close
            </Link>
          ) : null}
        </div>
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
