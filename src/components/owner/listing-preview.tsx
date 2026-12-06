"use client";

import { Camera, Hand, Zap } from "lucide-react";
import { formatMoney } from "@/lib/search/format";
import { cn } from "@/lib/utils/cn";

export type PreviewState = {
  coverUrl: string | null;
  title: string;
  categoryName: string | null;
  area: string;
  dailyRateCents: number;
  weeklyBps: number;
  monthlyBps: number;
  bookingMode: "instant" | "request";
  windowDays: number | null;
  /** Set only when the listing opens after today. */
  opensOn: string | null;
  delivery: boolean;
  /** Dates are open for bids (bidding screen and live screen). */
  bidding?: boolean;
};

const fmt = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "How renters will see it" (`.lcard`): updates as the owner fills in the steps. Never shows internal values. */
export function ListingPreview({
  state,
  note = "Updates as you go.",
  weeklyMinDays,
  monthlyMinDays,
}: {
  state: PreviewState;
  note?: string;
  weeklyMinDays: number;
  monthlyMinDays: number;
}) {
  const tags: { text: string; warn?: boolean }[] = [];
  if (state.weeklyBps > 0 && (state.windowDays ?? weeklyMinDays) >= weeklyMinDays)
    tags.push({ text: `${state.weeklyBps / 100}% off weekly` });
  if (state.monthlyBps > 0 && (state.windowDays ?? monthlyMinDays) >= monthlyMinDays)
    tags.push({ text: `${state.monthlyBps / 100}% off monthly` });
  if (state.opensOn) tags.push({ text: `Available from ${fmt(state.opensOn)}` });
  if (state.delivery) tags.push({ text: "Delivery" });
  if (state.bidding) tags.push({ text: "Open for bids", warn: true });

  return (
    <div>
      <p className="mb-2 flex items-center gap-2 text-label-md text-muted-foreground">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
        Live preview
      </p>
      <div className="overflow-hidden rounded-lg border border-border bg-card shadow-preview">
        <div className="grid aspect-[4/3] place-items-center bg-surface-high text-body-md text-muted-foreground">
          {state.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- signed or blob URL
            <img src={state.coverUrl} alt="" className="size-full object-cover" />
          ) : (
            <Camera aria-label="No photo yet" className="size-12 text-muted-foreground/60" strokeWidth={1.25} />
          )}
        </div>
        <div className="px-4 pt-3.5 pb-4">
          <h3
            className={cn(
              "text-[1.0625rem] leading-[1.375rem] font-semibold",
              state.title ? "text-foreground" : "text-muted-foreground/70",
            )}
          >
            {state.title || "Your item title"}
          </h3>
          <p className="mt-0.5 text-body-md text-muted-foreground">
            {state.categoryName ?? "Category"} · {state.area || "your area"}
          </p>
          <p className="mt-2.5 text-label-lg font-normal text-foreground">
            <b className="text-[1.25rem] font-bold">{state.dailyRateCents > 0 ? formatMoney(state.dailyRateCents) : "$—"}</b>{" "}
            / day
          </p>
          {tags.length > 0 ? (
            <ul className="mt-2.5 flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <li
                  key={t.text}
                  className={cn(
                    "rounded-full px-2.25 py-0.75 text-label-sm font-semibold",
                    t.warn ? "bg-warning-container text-warning-foreground" : "bg-selected text-primary",
                  )}
                >
                  {t.text}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-selected px-2.5 py-1 text-label-sm font-semibold text-primary">
              {state.bookingMode === "request" ? (
                <Hand aria-hidden="true" className="size-3.5" />
              ) : (
                <Zap aria-hidden="true" className="size-3.5" />
              )}
              {state.bookingMode === "request" ? "Request to book" : "Instant book"}
            </span>
            <span className="rounded-full bg-primary px-3 py-1.5 text-label-md font-semibold text-primary-foreground">
              {state.bookingMode === "request" ? "Request to book" : "Book now"}
            </span>
          </div>
        </div>
      </div>
      <p className="mt-2.5 text-label-md font-normal text-muted-foreground">{note}</p>
    </div>
  );
}
