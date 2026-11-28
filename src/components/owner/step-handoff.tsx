"use client";

import { useState } from "react";
import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { CheckboxField } from "@/components/ui/checkbox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch";
import { PickupHoursFields, usePickupHours } from "@/components/owner/pickup-hours-editor";
import { StepShell, fieldError, type StepProps } from "@/components/owner/step-shell";
import {
  bpsToPercent,
  centsToDollars,
  dollarsToCents,
  percentToBps,
} from "@/components/owner/wizard-client";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Step 5 (07c): pickup area, optional delivery windows and installation. */
export function StepHandoff({ data, config, error, saving, save, back }: StepProps) {
  const h = data.handoff;
  const [area, setArea] = useState(h?.area ?? "");
  const [pickupArea, setPickupArea] = useState(h?.pickupArea ?? "");
  const [zip, setZip] = useState(h?.zip ?? "");
  const [street, setStreet] = useState(h?.street ?? "");
  const [unit, setUnit] = useState(h?.unit ?? "");
  const [city, setCity] = useState(h?.city ?? "");
  const [state, setState] = useState(h?.state ?? "");
  const [placeId, setPlaceId] = useState(h?.placeId ?? "");
  const [delivery, setDelivery] = useState(h?.deliveryEnabled ?? false);
  const [fee, setFee] = useState(centsToDollars(h?.tripFeeCents));
  const [roundTrip, setRoundTrip] = useState(bpsToPercent(h?.roundTripDiscountBps));
  const [radius, setRadius] = useState(String(h?.radiusMiles ?? config.defaultRadiusMiles));
  const [days, setDays] = useState<number[]>(h?.days ?? []);
  const [start, setStart] = useState(h?.start ?? "09:00");
  const [end, setEnd] = useState(h?.end ?? "18:00");
  const [capacity, setCapacity] = useState(String(h?.capacity ?? config.defaultSlotCapacity));
  const [install, setInstall] = useState(h?.installationOffered ?? false);
  const [installFee, setInstallFee] = useState(centsToDollars(h?.installationFeeCents));
  const [local, setLocal] = useState<Record<string, string>>({});
  const hours = usePickupHours(data.id);
  const pickupOnly = data.biddingEnabled;
  const slotHours = config.slotMinutes / 60;

  async function submit() {
    const next: Record<string, string> = {};
    if (area.trim().length < 2) next.area = "Enter your neighborhood.";
    if (pickupArea.trim().length < 2) next.pickupArea = "Describe the pickup area.";
    if (!/^\d{5}$/.test(zip.trim())) next.zip = "Enter a 5-digit ZIP code.";
    if (street.trim().length < 3) next.street = "Enter the street address.";
    if (city.trim().length < 2) next.city = "Enter the city.";
    if (!/^[A-Za-z]{2}$/.test(state.trim())) next.state = "Enter the 2-letter state.";
    const tripFee = dollarsToCents(fee);
    const radiusMiles = Number(radius);
    const cap = /^\d+$/.test(capacity) ? Number(capacity) : null;
    const instFee = dollarsToCents(installFee);
    if (delivery) {
      if (tripFee == null) next.fee = "Enter the round-trip delivery fee.";
      if (!(radiusMiles > 0)) next.radius = "Enter a delivery radius.";
      if (days.length === 0) next.days = "Choose at least one delivery day.";
      if (!start || !end || end <= start) next.hours = "Delivery hours must end after they start.";
      if (cap == null || cap < 1) next.capacity = "Enter a capacity of at least 1.";
      if (install && instFee == null) next.installFee = "Enter the installation fee.";
    }
    setLocal(next);
    if (Object.keys(next).length > 0) return;
    // Pickup hours save first; they move the listing's update token the handoff save must send.
    const saved = await hours.persist();
    if (!saved.ok) return;
    void save("handoff", {
      area,
      pickupArea,
      zip: zip.trim(),
      street: street.trim(),
      unit: unit.trim(),
      city: city.trim(),
      state: state.trim().toUpperCase(),
      placeId,
      deliveryEnabled: delivery,
      tripFeeCents: delivery ? tripFee : null,
      roundTripDiscountBps: delivery ? (percentToBps(roundTrip) ?? 0) : null,
      radiusMiles: delivery ? radiusMiles : null,
      days: delivery ? days : null,
      start: delivery ? start : null,
      end: delivery ? end : null,
      capacity: delivery ? cap : null,
      installationOffered: delivery && install,
      installationFeeCents: delivery && install ? instFee : null,
      expectedUpdatedAt: saved.updatedAt ?? data.updatedAt,
    });
  }

  return (
    <StepShell
      title="Handoff & delivery"
      description="Renters see only your neighborhood. The exact pickup address is shared after booking."
      error={error}
      saving={saving}
      onBack={back}
      onSubmit={() => void submit()}
    >
      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <h3 className="text-title-md text-foreground">Exact pickup address</h3>
        <p className="text-body-md text-muted-foreground">
          Private. Shared with the renter only after booking. Pick a suggestion to fill the rest.
        </p>
        <FormField label="Street address" required error={local.street ?? fieldError(error, ["invalid_address"])}>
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
              }}
            />
          )}
        </FormField>
        <div className="grid gap-4 sm:grid-cols-4">
          <FormField label="Apt / Suite" optional>
            {(c) => <Input {...c} value={unit} maxLength={40} onChange={(e) => setUnit(e.target.value)} />}
          </FormField>
          <FormField label="City" required error={local.city}>
            {(c) => <Input {...c} value={city} maxLength={60} onChange={(e) => setCity(e.target.value)} />}
          </FormField>
          <FormField label="State" required error={local.state}>
            {(c) => <Input {...c} value={state} maxLength={2} onChange={(e) => setState(e.target.value)} />}
          </FormField>
          <FormField
            label="Pickup ZIP code"
            required
            error={local.zip ?? fieldError(error, ["unknown_zip"])}
          >
            {(c) => (
              <Input {...c} inputMode="numeric" value={zip} maxLength={5} onChange={(e) => setZip(e.target.value)} />
            )}
          </FormField>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField label="Neighborhood" required hint="Public." error={local.area ?? fieldError(error, ["invalid_area"])}>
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
          error={local.pickupArea ?? fieldError(error, ["invalid_pickup_area"])}
        >
          {(c) => (
            <Input {...c} value={pickupArea} maxLength={120} onChange={(e) => setPickupArea(e.target.value)} />
          )}
        </FormField>
      </div>

      <PickupHoursFields hours={hours} />

      <div className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4">
        <SwitchField
          label="Offer local delivery (both ways)"
          description={
            pickupOnly
              ? "Listings with live bidding are pickup only."
              : data.locks.deliveryLocked
                ? "Upcoming bookings use delivery, so it can't be turned off."
                : "Includes drop-off and return pickup."
          }
          checked={delivery}
          disabled={pickupOnly || (delivery && data.locks.deliveryLocked)}
          onCheckedChange={setDelivery}
        />
        {delivery ? (
          <div className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField
                label="Round-trip delivery fee ($)"
                error={local.fee ?? fieldError(error, ["invalid_fee", "fee_over_max"])}
              >
                {(c) => <Input {...c} inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />}
              </FormField>
              <FormField label="Round-trip discount (%)" optional>
                {(c) => (
                  <Input {...c} inputMode="decimal" value={roundTrip} onChange={(e) => setRoundTrip(e.target.value)} />
                )}
              </FormField>
              <FormField
                label="Delivery radius (miles)"
                error={local.radius ?? fieldError(error, ["radius_over_max"])}
              >
                {(c) => (
                  <Input {...c} inputMode="decimal" value={radius} onChange={(e) => setRadius(e.target.value)} />
                )}
              </FormField>
            </div>
            <fieldset className="flex flex-col gap-1">
              <legend className="text-label-md text-foreground">Delivery days</legend>
              <div className="grid grid-cols-2 gap-x-4 sm:grid-cols-4">
                {DAYS.map((name, d) => (
                  <CheckboxField
                    key={name}
                    label={name}
                    checked={days.includes(d)}
                    onCheckedChange={(on) =>
                      setDays((cur) => (on === true ? [...cur, d].sort() : cur.filter((x) => x !== d)))
                    }
                  />
                ))}
              </div>
              {local.days ?? fieldError(error, ["invalid_delivery_days"]) ? (
                <p role="alert" className="text-body-md text-destructive">
                  {local.days ?? error?.message}
                </p>
              ) : null}
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-3">
              <FormField
                label="Delivery hours: from"
                error={local.hours ?? fieldError(error, ["invalid_delivery_hours"])}
                hint={`Must fit at least one ${slotHours}-hour window.`}
              >
                {(c) => <Input {...c} type="time" value={start} onChange={(e) => setStart(e.target.value)} />}
              </FormField>
              <FormField label="Until">
                {(c) => <Input {...c} type="time" value={end} onChange={(e) => setEnd(e.target.value)} />}
              </FormField>
              <FormField
                label={`Slot capacity (per ${slotHours}h window)`}
                error={local.capacity ?? fieldError(error, ["capacity_over_max"])}
              >
                {(c) => (
                  <Input {...c} inputMode="numeric" value={capacity} onChange={(e) => setCapacity(e.target.value)} />
                )}
              </FormField>
            </div>
            <SwitchField
              label="Offer setup & installation"
              description={
                data.locks.installationLocked
                  ? "Upcoming bookings use installation, so it can't be turned off."
                  : undefined
              }
              checked={install}
              disabled={install && data.locks.installationLocked}
              onCheckedChange={setInstall}
            />
            {install ? (
              <FormField
                label="Installation fee ($)"
                className="sm:max-w-xs"
                error={
                  local.installFee ??
                  fieldError(error, ["installation_fee_over_max", "installation_requires_delivery"])
                }
              >
                {(c) => (
                  <Input {...c} inputMode="decimal" value={installFee} onChange={(e) => setInstallFee(e.target.value)} />
                )}
              </FormField>
            ) : null}
          </div>
        ) : null}
      </div>
    </StepShell>
  );
}
