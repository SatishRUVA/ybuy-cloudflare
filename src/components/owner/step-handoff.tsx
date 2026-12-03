"use client";

import { useEffect, useMemo, useState } from "react";
import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { Input, fieldClasses } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Choice } from "@/components/owner/choice";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import {
  Card,
  CardTitle,
  ErrorText,
  Field,
  Group,
  Hint,
  More,
  Slots,
  SwitchRow,
  linkButton,
  rangeInput,
} from "@/components/owner/wizard-ui";
import { cn } from "@/lib/utils/cn";
import { formatMoney } from "@/lib/search/format";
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
  }
  if (install) {
    if (instCents == null || instCents < 100) problems.installFee = "Enter the setup fee";
    else if (instCents > rules.maxInstallationFeeCents) problems.installFee = "That setup fee is above the maximum";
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
      title="Pickup"
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={submit}
      why={why}
    >
      <Card>
        <CardTitle>Pickup address</CardTitle>
        <Field label="Street address" required error={e("address") ?? fieldError(error, ["invalid_address"])}>
          {(c) => (
            <AddressAutocomplete
              {...c}
              kind="address"
              value={street}
              maxLength={200}
              placeholder="Start typing your address"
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
        </Field>
        <div className="flex flex-wrap items-start gap-x-3">
          <Field label="Apt / Suite" className="w-32">
            {(c) => <Input {...c} value={unit} maxLength={40} onChange={(ev) => setUnit(ev.target.value)} />}
          </Field>
          <Field label="City" required className="min-w-40 flex-1">
            {(c) => <Input {...c} value={city} maxLength={60} onChange={(ev) => setCity(ev.target.value)} />}
          </Field>
          <Field label="State" required className="w-24">
            {(c) => <Input {...c} value={state} maxLength={2} onChange={(ev) => setState(ev.target.value)} />}
          </Field>
          <Field label="Pickup ZIP code" required className="w-36" error={fieldError(error, ["unknown_zip"])}>
            {(c) => (
              <NumberInput {...c} value={zip} maxLength={5} autoComplete="postal-code" onValueChange={setZip} />
            )}
          </Field>
        </div>
        <div className="flex flex-wrap items-start gap-x-3">
          <Field
            label="Neighborhood"
            required
            hint="Public."
            className="min-w-52 flex-1"
            error={e("area") ?? fieldError(error, ["invalid_area"])}
          >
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
          </Field>
          <Field
            label="Pickup area"
            required
            hint='A short public description, like "Near Memorial Park".'
            className="min-w-52 flex-1"
            error={e("pickupArea") ?? fieldError(error, ["invalid_pickup_area"])}
          >
            {(c) => (
              <Input {...c} value={pickupArea} maxLength={120} onChange={(ev) => setPickupArea(ev.target.value)} />
            )}
          </Field>
        </div>
      </Card>

      <Card>
        <CardTitle>Handoff times</CardTitle>
        <Hint>On {daysText(openDays)}. Choose all that work.</Hint>
        <div className={custom ? "opacity-45" : undefined}>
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
        <button type="button" className={cn(linkButton, "mt-1 px-0")} onClick={() => setCustom((c) => !c)}>
          {custom ? "Use the time-of-day options instead" : "Set my own hours instead"}
        </button>
        {custom ? (
          <div className="flex flex-wrap gap-3">
            {(
              [
                ["From", from, setFrom],
                ["To", to, setTo],
              ] as const
            ).map(([label, v, set]) => (
              <Field key={label} label={label} className="mt-1">
                {(c) => (
                  <select
                    {...c}
                    className={cn(fieldClasses, "min-h-12 py-3")}
                    value={v}
                    onChange={(ev) => set(ev.target.value)}
                  >
                    {hourOptions(6, 22).map((t) => (
                      <option key={t} value={t}>
                        {rangeLabel({ open: t, close: t }).split(" – ")[0]}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            ))}
          </div>
        ) : null}
        {e("hours") ?? fieldError(error, ["invalid_hours", "invalid_preset"]) ? (
          <ErrorText>{e("hours") ?? error?.message}.</ErrorText>
        ) : null}
        <Hint className="mt-3.5">
          Renters choose a {pickupMinutes >= 60 ? `${pickupMinutes / 60}-hour` : `${pickupMinutes}-minute`} pickup time:
        </Hint>
        <Slots label="Pickup windows" items={pickupWindows} empty="Set your hours to see times." />
        <More summary="More options">
          <Group label="Handoffs at the same time">
            <Choice label="Handoffs at the same time" value={capacity} onChange={setCapacity} options={capOptions} />
            <Hint>Raise this if you have several units and can meet more than one renter at once.</Hint>
          </Group>
          <Group label="Time between rentals">
            <Choice label="Time between rentals" value={turnaround} onChange={setTurnaround} options={turnOptions} />
            <Hint>Gives you time to clean or charge the item before the next renter.</Hint>
          </Group>
        </More>
      </Card>

      <Card>
        <SwitchRow
          label="Delivery"
          description={
            data.locks.deliveryLocked
              ? "Upcoming bookings use delivery, so it can't be turned off."
              : "You drop it off and pick it up again. One fee covers both trips."
          }
          checked={delivery}
          disabled={delivery && data.locks.deliveryLocked}
          onCheckedChange={(on) => {
            setDelivery(on);
            if (!on && !data.locks.installationLocked) setInstall(false);
          }}
        />
        {delivery ? (
          <div>
            <Field
              label="Delivery fee for both trips"
              className="max-w-55"
              error={e("fee") ?? fieldError(error, ["invalid_fee", "fee_over_max"])}
            >
              {(c) => <NumberInput {...c} kind="money" prefix="$" value={fee} onValueChange={setFee} />}
            </Field>
            <Field
              label={`How far you'll go: ${radius} mile${radius === 1 ? "" : "s"}`}
              error={fieldError(error, ["radius_over_max"])}
            >
              {(c) => (
                <div>
                  <input
                    {...c}
                    type="range"
                    min={1}
                    max={Math.floor(rules.maxRadiusMiles)}
                    step={1}
                    value={radius}
                    onChange={(ev) => setRadius(Number(ev.target.value))}
                    className={rangeInput}
                  />
                  <div aria-hidden="true" className="flex justify-between text-label-md font-normal text-muted-foreground">
                    <span>1 mile</span>
                    <span>{Math.floor(rules.maxRadiusMiles)} miles</span>
                  </div>
                </div>
              )}
            </Field>
            <Hint className="mt-2.5">Renters choose a {slotHours}-hour delivery window:</Hint>
            <Slots
              label="Delivery windows"
              items={deliveryWindows}
              empty={`Your hours are too short for a ${slotHours}-hour window.`}
            />
          </div>
        ) : null}
        <div className="mt-4 border-t border-border pt-4">
          <SwitchRow
            label="Setup assistance"
            description={
              data.locks.installationLocked
                ? "Upcoming bookings include setup, so it can't be turned off."
                : "You set it up for the renter when you drop it off. They can add it at checkout."
            }
            checked={install}
            disabled={install && data.locks.installationLocked}
            onCheckedChange={(on) => {
              setInstall(on);
              // Setup happens at the renter's place, so it comes with delivery.
              if (on) setDelivery(true);
            }}
          />
          {install ? (
            <Field
              label="Setup fee"
              hint={`Up to ${formatMoney(rules.maxInstallationFeeCents)}.`}
              className="max-w-55"
              error={e("installFee") ?? fieldError(error, ["installation_fee_over_max", "installation_requires_delivery"])}
            >
              {(c) => <NumberInput {...c} kind="money" prefix="$" value={installFee} onValueChange={setInstallFee} />}
            </Field>
          ) : null}
        </div>
      </Card>
    </StepShell>
  );
}
