"use client";

import { useEffect, useMemo, useState } from "react";
import { Hand, Zap } from "lucide-react";
import { NumberInput } from "@/components/ui/number-input";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { Card, ErrorText, Field, Hint, NumberStepper } from "@/components/owner/wizard-ui";
import { centsToDollars, dollarsToCents } from "@/components/owner/wizard-client";
import { suggestedDailyCents } from "@/lib/listing/window";
import { formatMoney } from "@/lib/search/format";

const pct = (bps: number | null | undefined) => Math.round((bps ?? 0) / 100);

/** Price screen, part 1: daily price, units, weekly and monthly discounts (whole %), and what a renter pays. */
export function StepPricing({ data, config, error, saving, save, saveBookingMode, back, preview }: StepProps) {
  const p = data.pricing;
  const { pricing: rules } = config;
  const suggested = suggestedDailyCents(data.itemValueCents, rules.suggestedRateBps, rules.suggestedRateMinCents);
  const maxPct = Math.floor(rules.maxDiscountBps / 100);
  // The suggestion is a hint with a "Use" button, never a pre-filled price: the owner chooses it.
  const [rate, setRate] = useState(p ? centsToDollars(p.dailyRateCents) : "");
  const [qty, setQty] = useState(Math.max(p?.quantity ?? 1, 1));
  const [weekly, setWeekly] = useState(p ? pct(p.weeklyDiscountBps) : Math.min(10, maxPct));
  const [monthly, setMonthly] = useState(p ? pct(p.monthlyDiscountBps) : Math.min(25, maxPct));
  const [bookingMode, setBookingMode] = useState<"instant" | "request">(data.bookingMode ?? "instant");
  const [savingMode, setSavingMode] = useState(false);
  const [tried, setTried] = useState(false);
  const minQty = data.locks.minQuantity;

  const cents = dollarsToCents(rate);
  const weeklyBps = weekly * 100;
  const monthlyBps = monthly * 100;

  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    if (cents == null || cents < 100) out.rate = "Enter a daily price of at least $1.";
    if (qty < minQty) out.quantity = `At least ${minQty} (already booked).`;
    if (weeklyBps > rules.maxDiscountBps || monthlyBps > rules.maxDiscountBps) out.discounts = `Discounts can be up to ${maxPct}%.`;
    else if (monthlyBps < weeklyBps) out.discounts = "Make the monthly discount at least the weekly one.";
    return out;
  }, [cents, qty, minQty, weeklyBps, monthlyBps, rules.maxDiscountBps, maxPct]);
  const why = Object.values(problems)[0];

  useEffect(() => {
    preview({ dailyRateCents: cents ?? 0, weeklyBps, monthlyBps, bookingMode });
  }, [cents, weeklyBps, monthlyBps, bookingMode, preview]);

  async function changeBookingMode(value: string) {
    if (value !== "instant" && value !== "request") return;
    const next = value;
    setBookingMode(next);
    if (data.status !== "draft" && saveBookingMode) {
      setSavingMode(true);
      try {
        const saved = await saveBookingMode(next);
        if (!saved) setBookingMode(data.bookingMode ?? "instant");
      } finally {
        setSavingMode(false);
      }
    }
  }

  function submit() {
    setTried(true);
    if (why || cents == null) return;
    void save("pricing", {
      dailyRateCents: cents,
      quantity: qty,
      weeklyDiscountBps: weeklyBps,
      monthlyDiscountBps: monthlyBps,
      bookingMode,
      expectedUpdatedAt: data.updatedAt,
    });
  }

  const example = (days: number, label: string) => {
    if (!cents) return null;
    const off = days >= rules.monthlyMinDays ? monthlyBps : days >= rules.weeklyMinDays ? weeklyBps : 0;
    const full = cents * days;
    const net = Math.round((full * (10_000 - off)) / 10_000);
    return (
      <li key={days} className="rounded-md bg-surface-low px-3 py-2.5">
        <span className="block text-label-sm font-normal text-muted-foreground">{label}</span>
        <span className="text-title-md text-foreground tabular-nums">{formatMoney(net)}</span>
      </li>
    );
  };
  const discountError =
    problems.discounts ??
    (fieldError(error, ["invalid_discount", "discount_over_max", "monthly_below_weekly"]) ? error?.message : undefined);

  const quantityError = (tried ? problems.quantity : undefined) ?? fieldError(error, ["invalid_quantity", "locked_quantity"]);
  return (
    <StepShell title="Price" error={error} saving={saving} onBack={back} onSubmit={submit} why={why}>
      <Card>
        <Field
          className="mt-0 [&>div:last-of-type]:max-w-64"
          label="Daily price"
          required
          error={(tried ? problems.rate : undefined) ?? fieldError(error, ["invalid_rate", "invalid_price"])}
        >
          {(c) => (
            <NumberInput
              {...c}
              kind="money"
              prefix="$"
              suffix="per day"
              value={rate}
              onValueChange={setRate}
            />
          )}
        </Field>
        {suggested > 0 && cents !== suggested ? (
          <button
            type="button"
            className="mt-2.5 inline-flex min-h-9 cursor-pointer items-center rounded-full bg-selected px-3.5 py-1.5 text-label-md text-primary hover:bg-selected/70"
            onClick={() => setRate(centsToDollars(suggested))}
          >
            Similar items rent for about {formatMoney(suggested)} · Use it
          </button>
        ) : null}
        {cents ? (
          <ul aria-label="What a renter pays for 1 unit" className="mt-4 grid grid-cols-3 gap-2.5">
            {example(1, "1 day")}
            {example(rules.weeklyMinDays, rules.weeklyMinDays === 7 ? "1 week" : `${rules.weeklyMinDays} days`)}
            {example(rules.monthlyMinDays, `${rules.monthlyMinDays} days`)}
          </ul>
        ) : null}
      </Card>

      <Card>
        <div className="flex items-center justify-between gap-4 pb-3">
          <div>
            <p className="text-label-lg text-foreground">Weekly discount</p>
            <Hint>{rules.weeklyMinDays} days or more</Hint>
          </div>
          <NumberStepper label="Weekly discount, percent" value={weekly} onChange={setWeekly} min={0} max={maxPct} suffix="%" invalid={Boolean(discountError)} />
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-border py-3">
          <div>
            <p className="text-label-lg text-foreground">Monthly discount</p>
            <Hint>{rules.monthlyMinDays} days</Hint>
          </div>
          <NumberStepper label="Monthly discount, percent" value={monthly} onChange={setMonthly} min={0} max={maxPct} suffix="%" invalid={Boolean(discountError)} />
        </div>
        {discountError ? <ErrorText className="mb-2">{discountError}</ErrorText> : null}
        <div className="flex items-center justify-between gap-4 border-t border-border pt-3">
          <div>
            <p className="text-label-lg text-foreground">Quantity</p>
            <Hint>{data.locks.quantityLocked ? `At least ${minQty}, already booked` : "Identical units you can rent at once"}</Hint>
          </div>
          <NumberStepper label="Quantity" value={qty} onChange={setQty} min={Math.max(1, minQty)} max={99} invalid={Boolean(quantityError)} />
        </div>
        {quantityError ? <ErrorText>{quantityError}</ErrorText> : null}
      </Card>

      <Card>
        <h2 className="mb-3 text-title-md text-foreground">How renters book</h2>
        <RadioCardGroup
          aria-label="How renters book"
          value={bookingMode}
          aria-disabled={savingMode || undefined}
          onValueChange={(value) => void changeBookingMode(value)}
          className="grid gap-3 md:grid-cols-2"
        >
          <RadioCard
            value="instant"
            disabled={savingMode}
            title="Instant book"
            description={
              <>
                Renters book and pay right away.
                <span className="mt-1 block text-label-sm font-semibold text-primary">Recommended · more bookings</span>
              </>
            }
            icon={<Zap aria-hidden="true" />}
          />
          <RadioCard
            value="request"
            disabled={savingMode}
            title="Approve each request"
            description={`You accept or decline within ${config.pricing.bookingRequestHours} hours. Their card isn't charged until you accept.`}
            icon={<Hand aria-hidden="true" />}
          />
        </RadioCardGroup>
        {bookingMode === "request" ? (
          <p className="mt-3 rounded-md bg-surface-low px-3 py-2.5 text-body-md text-muted-foreground">
            Requests you don&apos;t answer in {config.pricing.bookingRequestHours} hours expire, and the renter&apos;s card is released.
          </p>
        ) : null}
      </Card>
    </StepShell>
  );
}
