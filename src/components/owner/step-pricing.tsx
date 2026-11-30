"use client";

import { useEffect, useMemo, useState } from "react";
import { NumberInput } from "@/components/ui/number-input";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { Card, ErrorText, Field, Hint, SwitchRow } from "@/components/owner/wizard-ui";
import { centsToDollars, dollarsToCents, percentToBps } from "@/components/owner/wizard-client";
import { suggestedDailyCents } from "@/lib/listing/window";
import { formatMoney } from "@/lib/search/format";

const pct = (bps: number) => String(Math.round(bps / 100));

/** Step 3: daily price, units, weekly and monthly discounts, with what a renter would pay. */
export function StepPricing({ data, config, error, saving, save, back, preview }: StepProps) {
  const p = data.pricing;
  const { pricing: rules } = config;
  const suggested = suggestedDailyCents(data.itemValueCents, rules.suggestedRateBps, rules.suggestedRateMinCents);
  const maxPct = Math.floor(rules.maxDiscountBps / 100);
  // The suggestion is a hint with a "Use" button, never a pre-filled price: the owner chooses it.
  const [rate, setRate] = useState(p ? centsToDollars(p.dailyRateCents) : "");
  const [quantity, setQuantity] = useState(String(p?.quantity ?? 1));
  const [discountsOn, setDiscountsOn] = useState(p ? p.weeklyDiscountBps > 0 || p.monthlyDiscountBps > 0 : true);
  const [weekly, setWeekly] = useState(p ? pct(p.weeklyDiscountBps) : String(Math.min(10, maxPct)));
  const [monthly, setMonthly] = useState(p ? pct(p.monthlyDiscountBps) : String(Math.min(25, maxPct)));
  const [tried, setTried] = useState(false);
  const minQty = data.locks.minQuantity;

  const cents = dollarsToCents(rate);
  const qty = /^\d+$/.test(quantity) ? Number(quantity) : null;
  const weeklyBps = discountsOn ? (percentToBps(weekly) ?? 0) : 0;
  const monthlyBps = discountsOn ? (percentToBps(monthly) ?? 0) : 0;

  const problems = useMemo(() => {
    const out: Record<string, string> = {};
    if (cents == null || cents < 100) out.rate = "Enter a daily price of at least $1.";
    if (qty == null || qty < 1) out.quantity = "Enter how many you have.";
    else if (qty < minQty) out.quantity = `At least ${minQty} (already booked).`;
    if (discountsOn) {
      if (percentToBps(weekly) == null || percentToBps(monthly) == null)
        out.discounts = "Enter a discount as a whole number, or turn discounts off.";
      else if (weeklyBps > rules.maxDiscountBps || monthlyBps > rules.maxDiscountBps)
        out.discounts = `Discounts can be up to ${maxPct}%.`;
      else if (monthlyBps < weeklyBps) out.discounts = "Make the monthly discount at least the weekly one.";
    }
    return out;
  }, [cents, qty, minQty, discountsOn, weekly, monthly, weeklyBps, monthlyBps, rules.maxDiscountBps, maxPct]);
  const why = Object.values(problems)[0];

  useEffect(() => {
    preview({ dailyRateCents: cents ?? 0, weeklyBps, monthlyBps });
  }, [cents, weeklyBps, monthlyBps, preview]);

  function submit() {
    setTried(true);
    if (why || cents == null || qty == null) return;
    void save("pricing", {
      dailyRateCents: cents,
      quantity: qty,
      weeklyDiscountBps: weeklyBps,
      monthlyDiscountBps: monthlyBps,
      expectedUpdatedAt: data.updatedAt,
    });
  }

  const example = (days: number, label: string) => {
    if (!cents) return null;
    const off = days >= rules.monthlyMinDays ? monthlyBps : days >= rules.weeklyMinDays ? weeklyBps : 0;
    const full = cents * days;
    const net = Math.round((full * (10_000 - off)) / 10_000);
    return (
      <tr key={days}>
        <td className="border-t border-border py-2.5">
          {label}
          {off ? <span className="ml-1.5 text-label-md text-primary">{off / 100}% off</span> : null}
        </td>
        <td className="border-t border-border py-2.5 text-right font-semibold">
          {off ? <s className="mr-1.5 text-label-md font-normal text-muted-foreground">{formatMoney(full)}</s> : null}
          {formatMoney(net)}
        </td>
      </tr>
    );
  };
  const discountError =
    (tried ? problems.discounts : undefined) ??
    (fieldError(error, ["invalid_discount", "discount_over_max", "monthly_below_weekly"]) ? error?.message : undefined);

  return (
    <StepShell
      title="Set your price"
      description={`Charge per day. Renters can book from 1 to ${rules.maxRentalDays} days.`}
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
      why={why}
    >
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field
            label="Price per day"
            required
            className="min-w-40 flex-1"
            error={(tried ? problems.rate : undefined) ?? fieldError(error, ["invalid_rate", "invalid_price"])}
          >
            {(c) => <NumberInput {...c} kind="money" prefix="$" value={rate} onValueChange={setRate} />}
          </Field>
          <Field
            label="How many do you have?"
            required
            className="w-45"
            error={(tried ? problems.quantity : undefined) ?? fieldError(error, ["invalid_quantity", "locked_quantity"])}
          >
            {(c) => (
              <NumberInput
                {...c}
                suffix={quantity === "1" ? "unit" : "units"}
                maxLength={3}
                value={quantity}
                disabled={data.locks.quantityLocked}
                onValueChange={setQuantity}
              />
            )}
          </Field>
        </div>
        {suggested > 0 ? (
          <p className="mt-3.5 flex flex-wrap items-center gap-2.5 rounded-md bg-selected px-3.5 py-2.5 text-body-md text-foreground">
            <span>
              Items like yours usually rent for about <strong>{formatMoney(suggested)}/day</strong>.
            </span>
            {cents !== suggested ? (
              <button
                type="button"
                className="min-h-9 cursor-pointer rounded-full bg-primary px-3.5 py-1.5 text-label-md text-primary-foreground"
                onClick={() => setRate(centsToDollars(suggested))}
              >
                Use {formatMoney(suggested)}
              </button>
            ) : null}
          </p>
        ) : null}
      </Card>

      <Card>
        <SwitchRow
          label="Discounts for longer rentals"
          description="Longer bookings mean fewer handoffs for you."
          checked={discountsOn}
          onCheckedChange={setDiscountsOn}
        />
        {discountsOn ? (
          <div className="flex flex-wrap items-end gap-3">
            <Field label={`A week or longer (${rules.weeklyMinDays}+ days)`} className="min-w-38 flex-1">
              {(c) => <NumberInput {...c} suffix="% off" maxLength={2} value={weekly} onValueChange={setWeekly} />}
            </Field>
            <Field label={`A full month (${rules.monthlyMinDays} days)`} className="min-w-38 flex-1">
              {(c) => <NumberInput {...c} suffix="% off" maxLength={2} value={monthly} onValueChange={setMonthly} />}
            </Field>
          </div>
        ) : null}
        {discountError ? <ErrorText>{discountError}</ErrorText> : null}
        {cents ? (
          <table aria-label="What a renter pays" className="mt-3 w-full border-collapse text-label-lg font-normal text-foreground">
            <tbody>
              <tr>
                <td colSpan={2} className="pt-1 pb-2.5 text-right text-body-md text-muted-foreground">
                  What a renter pays for 1 unit
                </td>
              </tr>
              {example(1, "1 day")}
              {example(rules.weeklyMinDays, rules.weeklyMinDays === 7 ? "1 week" : `${rules.weeklyMinDays} days`)}
              {example(rules.monthlyMinDays, `${rules.monthlyMinDays} days`)}
            </tbody>
          </table>
        ) : null}
        <Hint className="mt-2">Renters pay a service fee on top. You get the full amount shown.</Hint>
      </Card>
    </StepShell>
  );
}
