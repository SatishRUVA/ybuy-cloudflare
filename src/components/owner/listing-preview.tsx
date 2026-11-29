"use client";

import { formatCents } from "@/lib/search/format";

export type PreviewState = {
  coverUrl: string | null;
  title: string;
  categoryName: string | null;
  area: string;
  dailyRateCents: number;
  weeklyBps: number;
  monthlyBps: number;
  windowDays: number | null;
  /** Set only when the listing opens after today. */
  opensOn: string | null;
  delivery: boolean;
};

const fmt = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "How renters will see it": updates as the owner fills in the steps. Never shows internal values. */
export function ListingPreview({
  state,
  weeklyMinDays,
  monthlyMinDays,
}: {
  state: PreviewState;
  weeklyMinDays: number;
  monthlyMinDays: number;
}) {
  const tags: string[] = [];
  if (state.weeklyBps > 0 && (state.windowDays ?? weeklyMinDays) >= weeklyMinDays)
    tags.push(`${state.weeklyBps / 100}% off weekly`);
  if (state.monthlyBps > 0 && (state.windowDays ?? monthlyMinDays) >= monthlyMinDays)
    tags.push(`${state.monthlyBps / 100}% off monthly`);
  if (state.opensOn) tags.push(`Available from ${fmt(state.opensOn)}`);
  if (state.delivery) tags.push("Delivery");

  return (
    <div className="flex flex-col gap-2">
      <p className="text-label-md text-muted-foreground">How renters will see it</p>
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-card">
        <div className="flex aspect-square items-center justify-center bg-surface-low text-body-md text-muted-foreground">
          {state.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- signed or blob URL
            <img src={state.coverUrl} alt="" className="size-full object-cover" />
          ) : (
            "Your cover photo"
          )}
        </div>
        <div className="flex flex-col gap-1 p-4">
          <h3 className="text-title-md text-foreground">{state.title || "Your item title"}</h3>
          <p className="text-body-md text-muted-foreground">
            {state.categoryName ?? "Category"} · {state.area || "your area"}
          </p>
          <p className="text-body-md text-foreground">
            <strong>{state.dailyRateCents > 0 ? formatCents(state.dailyRateCents) : "$—"}</strong> / day
          </p>
          {tags.length > 0 ? (
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <li key={t} className="rounded-full bg-selected px-2.5 py-0.5 text-label-md text-selected-foreground">
                  {t}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
      <p className="text-body-sm text-muted-foreground">Updates as you go.</p>
    </div>
  );
}
