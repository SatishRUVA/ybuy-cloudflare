"use client";

import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import {
  bpsToPercent,
  centsToDollars,
  dollarsToCents,
  percentToBps,
} from "@/components/owner/wizard-client";

type Tier = { days: string; percent: string };

/** Step 3 (07b): daily rate, units, multi-day discounts. */
export function StepPricing({ data, config, error, saving, save, back }: StepProps) {
  const p = data.pricing;
  const [rate, setRate] = useState(p ? centsToDollars(p.dailyRateCents) : "");
  const [quantity, setQuantity] = useState(String(p?.quantity ?? 1));
  const [tiers, setTiers] = useState<Tier[]>(
    (p?.tiers ?? []).map((t) => ({ days: String(t.minDays), percent: bpsToPercent(t.percentOffBps) })),
  );
  const [local, setLocal] = useState<Record<string, string>>({});
  const minQty = data.locks.minQuantity;
  const maxPercent = config.maxDiscountBps / 100;

  function submit() {
    const next: Record<string, string> = {};
    const cents = dollarsToCents(rate);
    const qty = /^\d+$/.test(quantity) ? Number(quantity) : null;
    if (cents == null || cents <= 0) next.rate = "Enter a daily rate above $0.";
    if (qty == null || qty < 1) next.quantity = "Enter at least 1 unit.";
    const parsed = tiers.map((t) => ({
      minDays: /^\d+$/.test(t.days) ? Number(t.days) : null,
      percentOffBps: percentToBps(t.percent),
    }));
    if (parsed.some((t) => t.minDays == null || t.percentOffBps == null))
      next.tiers = "Fill in the days and percent for each discount, or remove it.";
    setLocal(next);
    if (Object.keys(next).length > 0 || cents == null || qty == null) return;
    void save("pricing", {
      dailyRateCents: cents,
      quantity: qty,
      tiers: parsed as { minDays: number; percentOffBps: number }[],
      expectedUpdatedAt: data.updatedAt,
    });
  }

  return (
    <StepShell
      title="Pricing & quantity"
      description="Renters see your daily rate. Fees and the refundable hold are added at checkout."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Daily rate ($/day)"
          required
          error={local.rate ?? fieldError(error, ["invalid_rate", "invalid_price"])}
        >
          {(c) => (
            <Input {...c} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} />
          )}
        </FormField>
        <FormField
          label="Units available"
          required
          hint={minQty > 1 ? `At least ${minQty} (already booked).` : undefined}
          error={local.quantity ?? fieldError(error, ["invalid_quantity", "locked_quantity"])}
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

      <fieldset className="flex flex-col gap-3">
        <legend className="text-title-md text-foreground">
          Multi-day discounts <span className="font-normal text-muted-foreground">(optional)</span>
        </legend>
        <p className="text-body-md text-muted-foreground">
          Up to {config.maxDiscountTiers} discounts, each up to {maxPercent}%. Longer rentals need a
          bigger discount.
        </p>
        {tiers.map((t, i) => (
          <div key={i} className="flex flex-wrap items-end gap-3">
            <FormField label={`Discount ${i + 1}: days`} className="w-28">
              {(c) => (
                <Input
                  {...c}
                  inputMode="numeric"
                  value={t.days}
                  onChange={(e) =>
                    setTiers((cur) => cur.map((x, j) => (j === i ? { ...x, days: e.target.value } : x)))
                  }
                />
              )}
            </FormField>
            <FormField label="% off" className="w-28">
              {(c) => (
                <Input
                  {...c}
                  inputMode="decimal"
                  value={t.percent}
                  onChange={(e) =>
                    setTiers((cur) =>
                      cur.map((x, j) => (j === i ? { ...x, percent: e.target.value } : x)),
                    )
                  }
                />
              )}
            </FormField>
            <Button
              type="button"
              variant="ghost"
              aria-label={`Remove discount ${i + 1}`}
              onClick={() => setTiers((cur) => cur.filter((_, j) => j !== i))}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        ))}
        {local.tiers ??
        fieldError(error, [
          "too_many_tiers",
          "invalid_discount",
          "invalid_discount_days",
          "discount_not_rising",
          "discount_over_max",
        ]) ? (
          <p role="alert" className="text-body-md text-destructive">
            {local.tiers ?? error?.message}
          </p>
        ) : null}
        {tiers.length < config.maxDiscountTiers ? (
          <Button
            type="button"
            variant="secondary"
            className="self-start"
            onClick={() => setTiers((cur) => [...cur, { days: "", percent: "" }])}
          >
            <Plus aria-hidden="true" />
            Add discount
          </Button>
        ) : null}
      </fieldset>
    </StepShell>
  );
}
