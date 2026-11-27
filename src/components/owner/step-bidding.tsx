"use client";

import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { centsToDollars, dollarsToCents } from "@/components/owner/wizard-client";
import { formatCents } from "@/lib/search/format";

/** ISO instant → value for <input type="datetime-local"> in the browser's zone. */
const toLocal = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const toIso = (local: string) => (local ? new Date(local).toISOString() : null);

const minutes = (m: number) =>
  m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? "" : "s"}` : m % 60 === 0 ? `${m / 60} h` : `${m} min`;

/** Bounds are enforced by the server; this only words them for the owner. */
function bounds(
  rate: number,
  b: { floorBps: number | null; capBps: number | null },
  format: (cents: number) => string,
) {
  const at = (bps: number) => format(Math.round((rate * bps) / 10_000));
  if (b.floorBps != null && b.capBps != null)
    return `Your starting bid must be between ${at(b.floorBps)} and ${at(b.capBps)} a day (${b.floorBps / 100}% to ${b.capBps / 100}% of your ${format(rate)} daily rate).`;
  if (b.floorBps != null)
    return `Your starting bid must be at least ${at(b.floorBps)} a day (${b.floorBps / 100}% of your daily rate).`;
  return `Your starting bid can be at most ${at(b.capBps ?? 0)} a day (${(b.capBps ?? 0) / 100}% of your daily rate).`;
}

/** Step 6: optional live bidding. Auctions are pickup only; the server checks every limit. */
export function StepBidding({ data, config, error, saving, save, back }: StepProps) {
  const a = data.auction;
  const [enabled, setEnabled] = useState(data.biddingEnabled);
  const [startDate, setStartDate] = useState(a?.startDate ?? "");
  const [endDate, setEndDate] = useState(a?.endDate ?? "");
  const [quantity, setQuantity] = useState(String(a?.quantity ?? 1));
  const [price, setPrice] = useState(centsToDollars(a?.startingPriceCents));
  const [startsAt, setStartsAt] = useState(toLocal(a?.startsAt ?? null));
  const [endsAt, setEndsAt] = useState(toLocal(a?.endsAt ?? null));
  const [cutoff, setCutoff] = useState(toLocal(a?.pickupCutoff ?? null));
  const [local, setLocal] = useState<Record<string, string>>({});
  const locked = data.locks.auctionLocked;
  const dis = locked;

  function submit() {
    if (!enabled) {
      void save("bidding", {
        enabled: false,
        startDate: null,
        endDate: null,
        quantity: null,
        startingPriceCents: null,
        startsAt: null,
        endsAt: null,
        pickupCutoff: null,
        expectedUpdatedAt: data.updatedAt,
      });
      return;
    }
    const next: Record<string, string> = {};
    const cents = dollarsToCents(price);
    const qty = /^\d+$/.test(quantity) ? Number(quantity) : null;
    if (!startDate || !endDate) next.dates = "Choose the rental range being auctioned.";
    if (cents == null || cents <= 0) next.price = "Enter a starting price above $0.";
    if (qty == null || qty < 1) next.quantity = "Enter at least 1 unit.";
    if (!endsAt) next.endsAt = "Choose when bidding closes.";
    if (!cutoff) next.cutoff = "Choose the pickup cutoff.";
    setLocal(next);
    if (Object.keys(next).length > 0) return;
    void save("bidding", {
      enabled: true,
      startDate,
      endDate,
      quantity: qty,
      startingPriceCents: cents,
      startsAt: toIso(startsAt),
      endsAt: toIso(endsAt),
      pickupCutoff: toIso(cutoff),
      expectedUpdatedAt: data.updatedAt,
    });
  }

  return (
    <StepShell
      title="Live bidding"
      description="Optional. Let neighbors bid on a rental range instead of booking at your daily rate."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
    >
      {locked ? (
        <Banner
          tone="info"
          title="Bidding is locked"
          description="This listing has an open auction, so its bidding details can't change."
        />
      ) : null}
      <SwitchField
        label="Enable live bidding"
        description="Bidding listings are pickup only. Delivery is turned off when you save."
        checked={enabled}
        disabled={dis}
        onCheckedChange={setEnabled}
      />
      {enabled && data.handoff?.deliveryEnabled ? (
        <Banner
          tone="warning"
          title="Delivery will be turned off"
          description="Auctions are pickup only. Delivery stays on only if upcoming bookings use it."
        />
      ) : null}
      {enabled && data.pricing && (config.auctionBounds.floorBps != null || config.auctionBounds.capBps != null) ? (
        <Banner
          tone="info"
          title="Starting bid limits"
          description={bounds(data.pricing.dailyRateCents, config.auctionBounds, formatCents)}
        />
      ) : null}
      {enabled ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="Rental range starts"
            error={local.dates ?? fieldError(error, ["invalid_dates", "dates_unavailable"])}
          >
            {(c) => (
              <Input {...c} type="date" value={startDate} disabled={dis} onChange={(e) => setStartDate(e.target.value)} />
            )}
          </FormField>
          <FormField label="Rental range ends" hint={`At most ${config.maxRentalDays} days.`}>
            {(c) => (
              <Input {...c} type="date" value={endDate} disabled={dis} onChange={(e) => setEndDate(e.target.value)} />
            )}
          </FormField>
          <FormField
            label="Starting bid ($/day)"
            error={local.price ?? fieldError(error, ["invalid_price"])}
          >
            {(c) => (
              <Input {...c} inputMode="decimal" value={price} disabled={dis} onChange={(e) => setPrice(e.target.value)} />
            )}
          </FormField>
          <FormField
            label="Units in the auction"
            hint={data.pricing ? `You have ${data.pricing.quantity}.` : undefined}
            error={local.quantity ?? fieldError(error, ["insufficient_quantity", "pricing_required"])}
          >
            {(c) => (
              <Input {...c} inputMode="numeric" value={quantity} disabled={dis} onChange={(e) => setQuantity(e.target.value)} />
            )}
          </FormField>
          <FormField label="Bidding opens" optional hint="Leave blank to open when the listing goes live.">
            {(c) => (
              <Input {...c} type="datetime-local" value={startsAt} disabled={dis} onChange={(e) => setStartsAt(e.target.value)} />
            )}
          </FormField>
          <FormField
            label="Bidding closes"
            hint={`Lasts ${minutes(config.auctionMinMinutes)} to ${minutes(config.auctionMaxMinutes)}.`}
            error={local.endsAt ?? fieldError(error, ["invalid_duration"])}
          >
            {(c) => (
              <Input {...c} type="datetime-local" value={endsAt} disabled={dis} onChange={(e) => setEndsAt(e.target.value)} />
            )}
          </FormField>
          <FormField
            label="Pickup cutoff"
            hint={`At least ${minutes(config.auctionCutoffGapMinutes)} after bidding closes.`}
            error={local.cutoff ?? fieldError(error, ["cutoff_too_close"])}
          >
            {(c) => (
              <Input {...c} type="datetime-local" value={cutoff} disabled={dis} onChange={(e) => setCutoff(e.target.value)} />
            )}
          </FormField>
        </div>
      ) : null}
    </StepShell>
  );
}
