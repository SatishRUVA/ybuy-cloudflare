"use client";

import { Trophy } from "lucide-react";
import type { AuctionState } from "@/lib/auctions/schema";
import { formatDailyRate } from "@/lib/search/format";
import { StatusPill } from "@/components/ui/status-pill";

const ago = (fromMs: number, nowMs: number) => {
  const mins = Math.max(0, Math.round((nowMs - fromMs) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return `${h} h ago`;
};

/** Anonymised bid history ("Bidder n"), highest first, as ranked by the server. */
export function BidHistory({ bids, nowMs }: { bids: AuctionState["bids"]; nowMs: number }) {
  return (
    <section
      aria-labelledby="bid-history-heading"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="bid-history-heading" className="text-title-lg text-foreground">
          Bids so far
        </h2>
        <p className="text-label-md text-muted-foreground">Daily rate</p>
      </div>
      {bids.length === 0 ? (
        <p className="text-body-md text-muted-foreground">No bids yet. Be the first.</p>
      ) : (
        <ol className="flex flex-col divide-y divide-border" data-testid="bid-history">
          {bids.map((b, i) => (
            <li key={b.id} className="flex items-center justify-between gap-3 py-3">
              <p className="flex flex-wrap items-center gap-2 text-body-md text-foreground">
                <span>
                  {b.mine ? "You" : b.label}
                  {b.mine ? <span className="text-muted-foreground"> ({b.label})</span> : null}
                </span>
                {i === 0 ? (
                  <StatusPill tone="success" icon={Trophy}>
                    Highest
                  </StatusPill>
                ) : null}
              </p>
              <p className="text-right">
                <span className="block text-price-md text-foreground">{formatDailyRate(b.amountCents)}</span>
                <span className="block text-label-sm text-muted-foreground" suppressHydrationWarning>
                  {ago(Date.parse(b.placedAt), nowMs)}
                </span>
              </p>
            </li>
          ))}
        </ol>
      )}
      <p className="text-label-sm text-muted-foreground">Bidders are shown anonymously.</p>
    </section>
  );
}
