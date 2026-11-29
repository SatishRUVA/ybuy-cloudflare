"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { centsToDollars, dollarsToCents, percentToBps } from "@/components/owner/wizard-client";
import { suggestedDailyCents } from "@/lib/listing/window";
import { formatCents } from "@/lib/search/format";

const pct = (bps: number) => String(Math.round(bps / 100));

/** Step 3: daily price, units, weekly and monthly discounts, with what a renter would pay. */
export function StepPricing({ data, config, error, saving, save, back, preview }: StepProps) {
  const p = data.pricing;
  const { pricing: rules } = config;
  const suggested = suggestedDailyCents(data.itemValueCents, rules.suggestedRateBps, rules.suggestedRateMinCents);
  const maxPct = Math.floor(rules.maxDiscountBps / 100);
  // Defaults that let owners continue: the suggested price and the suggested discounts.
  const [rate, setRate] = useState(p ? centsToDollars(p.dailyRateCents) : suggested ? centsToDollars(suggested) : "");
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
        <td className="py-1.5 pr-4 text-foreground">
          {label}
          {off ? <span className="ml-2 text-label-md text-primary">{off / 100}% off</span> : null}
        </td>
        <td className="py-1.5 text-right text-foreground">
          {off ? <s className="mr-2 text-muted-foreground">{formatCents(full)}</s> : null}
          {formatCents(net)}
        </td>
      </tr>
    );
  };

  return (
    <StepShell
      title="Set your price"
      description="Renters pay a service fee on top. You get the full amount you set."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
      why={why}
    >
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField
            label="Price per day ($)"
            required
            error={(tried ? problems.rate : undefined) ?? fieldError(error, ["invalid_rate", "invalid_price"])}
          >
            {(c) => <Input {...c} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />}
          </FormField>
          <FormField
            label="How many do you have?"
            required
            error={(tried ? problems.quantity : undefined) ?? fieldError(error, ["invalid_quantity", "locked_quantity"])}
          >
            {(c) => (
              <Input
                {...c}
                inputMode="numeric"
                value={quantity}
                disabled={data.locks.quantityLocked}
                onChange={(e) => setQuantity(e.target.value)}
              />
            )}
          </FormField>
        </div>
        {suggested > 0 ? (
          <p className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-low px-3 py-2 text-body-md text-foreground">
            Items like yours usually rent for about <strong>{formatCents(suggested)}/day</strong>.
            {cents !== suggested ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => setRate(centsToDollars(suggested))}>
                Use {formatCents(suggested)}
              </Button>
            ) : null}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <SwitchField
          label="Discounts for longer rentals"
          description="Longer bookings mean fewer handoffs for you."
          checked={discountsOn}
          onCheckedChange={setDiscountsOn}
        />
        {discountsOn ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label={`A week or longer (${rules.weeklyMinDays}+ days), % off`}>
              {(c) => <Input {...c} inputMode="numeric" value={weekly} onChange={(e) => setWeekly(e.target.value)} />}
            </FormField>
            <FormField label={`A full month (${rules.monthlyMinDays} days), % off`}>
              {(c) => <Input {...c} inputMode="numeric" value={monthly} onChange={(e) => setMonthly(e.target.value)} />}
            </FormField>
          </div>
        ) : null}
        {(tried ? problems.discounts : undefined) ?? fieldError(error, ["invalid_discount", "discount_over_max", "monthly_below_weekly"]) ? (
          <p role="alert" className="text-body-md text-destructive">
            {(tried ? problems.discounts : undefined) ?? error?.message}
          </p>
        ) : null}
        {cents ? (
          <table aria-label="What a renter pays" className="w-full text-body-md">
            <caption className="pb-1 text-left text-body-md text-muted-foreground">What a renter pays for 1 unit</caption>
            <tbody>
              {example(1, "1 day")}
              {example(rules.weeklyMinDays, `${rules.weeklyMinDays} days`)}
              {example(rules.monthlyMinDays, `${rules.monthlyMinDays} days`)}
            </tbody>
          </table>
        ) : null}
      </div>
    </StepShell>
  );
}
