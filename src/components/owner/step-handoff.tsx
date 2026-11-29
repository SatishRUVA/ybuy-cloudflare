"use client";

import { useEffect, useMemo, useState } from "react";
import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch";
import { Choice } from "@/components/owner/choice";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import { centsToDollars, dollarsToCents } from "@/components/owner/wizard-client";
import {
  DAY_SETS,
  daysText,
  hourOptions,
  mergeRanges,
  presetsMatching,
  presetRanges,
  rangeLabel,
  slotWindows,
  type HourRange,
} from "@/lib/listing/window";

const hoursText = (r: HourRange[]) => mergeRanges(r).map(rangeLabel).join(", ") || "No hours set";

/** Step 5: pickup address, handoff times, delivery (one round-trip fee) and setup help. */
export function StepHandoff({ data, config, error, saving, save, back, preview }: StepProps) {
  const h = data.handoff;
  const rules = config.handoff;
  const openDays = data.window?.weekdays.length ? data.window.weekdays : DAY_SETS.all;

  // Saved hours come back per weekday; the first open weekday tells us which choice made them.
  const saved = useMemo(() => {
    const first = data.pickupHours.find((x) => openDays.includes(x.weekday));
    if (!first) return null;
    return data.pickupHours.filter((x) => x.weekday === first.weekday).map((x) => ({ open: x.open, close: x.close }));
  }, [data.pickupHours, openDays]);
  const savedPresets = saved ? presetsMatching(rules.presets, saved) : null;

  const [area, setArea] = useState(h?.area ?? "");
  const [pickupArea, setPickupArea] = useState(h?.pickupArea ?? "");
  const [zip, setZip] = useState(h?.zip ?? "");
  const [street, setStreet] = useState(h?.street ?? "");
  const [unit, setUnit] = useState(h?.unit ?? "");
  const [city, setCity] = useState(h?.city ?? "");
  const [state, setState] = useState(h?.state ?? "");
  const [placeId, setPlaceId] = useState(h?.placeId ?? "");
  const [chosen, setChosen] = useState<string[]>(
    savedPresets ?? (saved ? [] : rules.presets.slice(0, 2).map((p) => p.id)),
  );
  const [custom, setCustom] = useState(Boolean(saved) && !savedPresets);
  const [from, setFrom] = useState(saved && !savedPresets ? (saved[0]?.open ?? "09:00") : "09:00");
  const [to, setTo] = useState(saved && !savedPresets ? (saved[saved.length - 1]?.close ?? "17:00") : "17:00");
  const [capacity, setCapacity] = useState(h?.capacity ?? data.pickupHours[0]?.capacity ?? rules.defaultSlotCapacity);
  const [turnaround, setTurnaround] = useState(data.turnaroundDays);
  const [delivery, setDelivery] = useState(h?.deliveryEnabled ?? false);
  const [fee, setFee] = useState(centsToDollars(h?.deliveryFeeCents));
  const [radius, setRadius] = useState(h?.radiusMiles ?? rules.defaultRadiusMiles);
  const [install, setInstall] = useState(h?.installationOffered ?? false);
  const [installFee, setInstallFee] = useState(centsToDollars(h?.installationFeeCents));
  const [tried, setTried] = useState(false);

  const ranges: HourRange[] = custom
    ? to > from
      ? [{ open: from, close: to }]
      : []
    : presetRanges(rules.presets, chosen);
  const pickupWindows = slotWindows(ranges, rules.pickupSlotMinutes);
  const deliveryWindows = slotWindows(ranges, rules.deliverySlotMinutes);
  const slotHours = rules.deliverySlotMinutes / 60;
  const pickupMinutes = rules.pickupSlotMinutes;

  const feeCents = dollarsToCents(fee);
  const instCents = dollarsToCents(installFee);
  const problems: Record<string, string> = {};
  if (street.trim().length < 3 || city.trim().length < 2 || !/^[A-Za-z]{2}$/.test(state.trim()) || !/^\d{5}$/.test(zip.trim()))
    problems.address = "Choose your pickup address";
  if (area.trim().length < 2) problems.area = "Enter your neighborhood";
  if (pickupArea.trim().length < 2) problems.pickupArea = "Describe the pickup area";
  if (custom ? to < from || slotWindows(ranges, pickupMinutes).length === 0 : chosen.length === 0)
    problems.hours = custom ? "Handoff hours need to be at least an hour" : "Choose at least one time of day";
  if (delivery) {
    if (feeCents == null) problems.fee = "Enter the delivery fee for both trips";
    else if (feeCents > rules.maxDeliveryFeeCents) problems.fee = "That delivery fee is above the maximum";
    if (deliveryWindows.length === 0 && !problems.hours)
      problems.hours = `Your hours are too short for a ${slotHours}-hour delivery window`;
    if (install && instCents == null) problems.installFee = "Enter the setup fee";
  }
  const why = Object.values(problems)[0];

  useEffect(() => {
    preview({ area: area.trim(), delivery });
  }, [area, delivery, preview]);

  function submit() {
    setTried(true);
    if (why) return;
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || data.timezone || null;
    void save("handoff", {
      area: area.trim(),
      pickupArea: pickupArea.trim(),
      zip: zip.trim(),
      street: street.trim(),
      unit: unit.trim(),
      city: city.trim(),
      state: state.trim().toUpperCase(),
      placeId,
      presets: custom ? null : chosen,
      customHours: custom ? openDays.map((weekday) => ({ weekday, open: from, close: to })) : null,
      timezone: data.timezone ?? zone,
      capacity,
      turnaroundDays: turnaround,
      deliveryEnabled: delivery,
      deliveryFeeCents: delivery ? feeCents : null,
      radiusMiles: delivery ? radius : null,
      installationOffered: delivery && install,
      installationFeeCents: delivery && install ? instCents : null,
      expectedUpdatedAt: data.updatedAt,
    });
  }

  const e = (key: string) => (tried ? problems[key] : undefined);
  const capOptions = Array.from({ length: Math.min(rules.maxSlotCapacity, 3) }, (_, i) => ({
    value: i + 1,
    label: String(i + 1),
  }));
  const turnOptions = Array.from({ length: rules.maxTurnaroundDays + 1 }, (_, i) => ({
    value: i,
    label: i === 0 ? "None" : `${i} day${i === 1 ? "" : "s"}`,
  }));

  return (
    <StepShell
      title="How renters get it"
      description="Renters pick a time that works for you. You'll both confirm with a PIN at handoff."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
      why={why}
    >
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <h3 className="text-title-md text-foreground">Where do they pick it up?</h3>
        <p className="text-body-md text-muted-foreground">
          Renters see your neighborhood only. The full address is shared after booking. Pick a suggestion to fill the rest.
        </p>
        <FormField label="Street address" required error={e("address") ?? fieldError(error, ["invalid_address"])}>
          {(c) => (
            <AddressAutocomplete
              {...c}
              kind="address"
              value={street}
              maxLength={200}
              onValueChange={(text) => {
                setStreet(text);
                setPlaceId("");
              }}
              onSelect={(p) => {
                setStreet(p.street || street);
                setCity(p.city);
                setState(p.state);
                setZip(p.zip);
                setPlaceId(p.placeId);
                if (!area.trim() && p.neighborhood) setArea(p.neighborhood);
                if (!pickupArea.trim() && (p.neighborhood || p.city)) setPickupArea(`Near ${p.neighborhood || p.city}`);
              }}
            />
          )}
        </FormField>
        <div className="grid gap-4 sm:grid-cols-4">
          <FormField label="Apt / Suite" optional>
            {(c) => <Input {...c} value={unit} maxLength={40} onChange={(ev) => setUnit(ev.target.value)} />}
          </FormField>
          <FormField label="City" required>
            {(c) => <Input {...c} value={city} maxLength={60} onChange={(ev) => setCity(ev.target.value)} />}
          </FormField>
          <FormField label="State" required>
            {(c) => <Input {...c} value={state} maxLength={2} onChange={(ev) => setState(ev.target.value)} />}
          </FormField>
          <FormField label="Pickup ZIP code" required error={fieldError(error, ["unknown_zip"])}>
            {(c) => (
              <Input {...c} inputMode="numeric" value={zip} maxLength={5} onChange={(ev) => setZip(ev.target.value)} />
            )}
          </FormField>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Neighborhood" required hint="Public." error={e("area") ?? fieldError(error, ["invalid_area"])}>
            {(c) => (
              <AddressAutocomplete
                {...c}
                kind="place"
                value={area}
                maxLength={80}
                onValueChange={setArea}
                onSelect={(p) => {
                  setArea(p.neighborhood || p.city || area);
                  if (!pickupArea.trim()) setPickupArea(`Near ${p.neighborhood || p.city}`);
                }}
              />
            )}
          </FormField>
          <FormField
            label="Pickup area"
            required
            hint='A short public description, like "Near Memorial Park".'
            error={e("pickupArea") ?? fieldError(error, ["invalid_pickup_area"])}
          >
            {(c) => (
              <Input {...c} value={pickupArea} maxLength={120} onChange={(ev) => setPickupArea(ev.target.value)} />
            )}
          </FormField>
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <h3 className="text-title-md text-foreground">What hours work for handoffs?</h3>
        <p className="text-body-md text-muted-foreground">
          On the days you&apos;re available: {daysText(openDays)}. Choose all that work.
        </p>
        <div className={custom ? "opacity-50" : undefined}>
          <Choice
            multiple
            variant="card"
            label="Times of day"
            value={custom ? [] : chosen}
            onChange={(id: string) => {
              setCustom(false);
              setChosen((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
            }}
            options={rules.presets.map((p) => ({
              value: p.id,
              label: p.label,
              description: hoursText([{ open: p.open, close: p.close }]),
            }))}
          />
        </div>
        <button
          type="button"
          className="self-start text-label-lg text-primary underline underline-offset-2"
          onClick={() => setCustom((c) => !c)}
        >
          {custom ? "Use the time-of-day options instead" : "Set my own hours instead"}
        </button>
        {custom ? (
          <div className="grid max-w-md gap-4 sm:grid-cols-2">
            <FormField label="From">
              {(c) => (
                <select {...c} className="min-h-11 rounded-lg border border-input bg-card px-3" value={from} onChange={(ev) => setFrom(ev.target.value)}>
                  {hourOptions(6, 22).map((t) => (
                    <option key={t} value={t}>{rangeLabel({ open: t, close: t }).split(" – ")[0]}</option>
                  ))}
                </select>
              )}
            </FormField>
            <FormField label="To">
              {(c) => (
                <select {...c} className="min-h-11 rounded-lg border border-input bg-card px-3" value={to} onChange={(ev) => setTo(ev.target.value)}>
                  {hourOptions(6, 22).map((t) => (
                    <option key={t} value={t}>{rangeLabel({ open: t, close: t }).split(" – ")[0]}</option>
                  ))}
                </select>
              )}
            </FormField>
          </div>
        ) : null}
        {e("hours") ?? fieldError(error, ["invalid_hours", "invalid_preset"]) ? (
          <p role="alert" className="text-body-md text-destructive">
            {e("hours") ?? error?.message}.
          </p>
        ) : null}
        <p className="text-body-md text-muted-foreground">
          Renters choose a {pickupMinutes >= 60 ? `${pickupMinutes / 60}-hour` : `${pickupMinutes}-minute`} pickup time:
        </p>
        <ul className="flex flex-wrap gap-2" aria-label="Pickup windows">
          {pickupWindows.length ? (
            pickupWindows.map((w) => (
              <li key={w} className="rounded-full border border-border px-3 py-1 text-body-md text-foreground">{w}</li>
            ))
          ) : (
            <li className="text-body-md text-muted-foreground">Set your hours to see times.</li>
          )}
        </ul>
        <details className="rounded-lg border border-border p-3">
          <summary className="cursor-pointer text-label-lg text-foreground">More options</summary>
          <div className="mt-3 flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <span className="text-label-lg text-foreground">Handoffs at the same time</span>
              <Choice label="Handoffs at the same time" value={capacity} onChange={setCapacity} options={capOptions} />
              <p className="text-body-md text-muted-foreground">
                Raise this if you have several units and can meet more than one renter at once.
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-label-lg text-foreground">Time between rentals</span>
              <Choice label="Time between rentals" value={turnaround} onChange={setTurnaround} options={turnOptions} />
              <p className="text-body-md text-muted-foreground">
                Gives you time to clean or charge the item before the next renter.
              </p>
            </div>
          </div>
        </details>
      </div>

      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <SwitchField
          label="Offer delivery"
          description={
            data.locks.deliveryLocked
              ? "Upcoming bookings use delivery, so it can't be turned off."
              : "You drop it off and pick it up again. One fee covers both trips."
          }
          checked={delivery}
          disabled={delivery && data.locks.deliveryLocked}
          onCheckedChange={setDelivery}
        />
        {delivery ? (
          <div className="flex flex-col gap-4">
            <FormField
              label="Delivery fee for both trips ($)"
              className="sm:max-w-xs"
              error={e("fee") ?? fieldError(error, ["invalid_fee", "fee_over_max"])}
            >
              {(c) => <Input {...c} inputMode="decimal" value={fee} onChange={(ev) => setFee(ev.target.value)} />}
            </FormField>
            <FormField
              label={`How far you'll go: ${radius} mile${radius === 1 ? "" : "s"}`}
              error={fieldError(error, ["radius_over_max"])}
            >
              {(c) => (
                <input
                  {...c}
                  type="range"
                  min={1}
                  max={Math.floor(rules.maxRadiusMiles)}
                  step={1}
                  value={radius}
                  onChange={(ev) => setRadius(Number(ev.target.value))}
                  className="accent-primary"
                />
              )}
            </FormField>
            <p className="text-body-md text-muted-foreground">Renters choose a {slotHours}-hour delivery window:</p>
            <ul className="flex flex-wrap gap-2" aria-label="Delivery windows">
              {deliveryWindows.length ? (
                deliveryWindows.map((w) => (
                  <li key={w} className="rounded-full border border-border px-3 py-1 text-body-md text-foreground">{w}</li>
                ))
              ) : (
                <li className="text-body-md text-muted-foreground">
                  Your hours are too short for a {slotHours}-hour window.
                </li>
              )}
            </ul>
            <div className="border-t border-border pt-4">
              <SwitchField
                label="Offer setup help"
                description={
                  data.locks.installationLocked
                    ? "Upcoming bookings use setup help, so it can't be turned off."
                    : "You set it up when you deliver it."
                }
                checked={install}
                disabled={install && data.locks.installationLocked}
                onCheckedChange={setInstall}
              />
              {install ? (
                <FormField
                  label="Setup fee ($)"
                  className="sm:max-w-xs"
                  error={e("installFee") ?? fieldError(error, ["installation_fee_over_max", "installation_requires_delivery"])}
                >
                  {(c) => (
                    <Input {...c} inputMode="decimal" value={installFee} onChange={(ev) => setInstallFee(ev.target.value)} />
                  )}
                </FormField>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </StepShell>
  );
}
