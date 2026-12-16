"use client";

import { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import { CalendarClock, Lock, MapPin, ShieldCheck, Truck, Wrench } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import { StickyActionBar } from "@/components/layout/sticky-action-bar";
import { LiabilityNote } from "@/components/booking/liability-note";
import { PickupWindowPicker, windowMissing } from "@/components/booking/pickup-window-picker";
import { Banner } from "@/components/ui/banner";
import { LocalTime } from "@/components/ui/local-time";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { Input } from "@/components/ui/input";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { StatusPill } from "@/components/ui/status-pill";
import { SwitchField } from "@/components/ui/switch";
import type { CreateBookingRequest, DeliverySlot } from "@/lib/booking/schema";
import {
  BookingRejected,
  useCreateBooking,
  useDeliverySlots,
  useStartCheckout,
} from "@/lib/queries/use-booking";
import { usePickupSlots } from "@/lib/queries/use-handoff";
import { useAvailability } from "@/lib/queries/use-availability";
import { useQuote } from "@/lib/queries/use-quote";
import type { DeliveryType, Handoff, Quote, QuoteRequest } from "@/lib/quote/schema";
import { formatBps, formatCents } from "@/lib/search/format";
import { PayNowLink } from "@/components/payments/pay-now-link";
import { formatDateSpan, formatShortDate, formatWindow } from "./format";
import { useViewerTimeZone } from "@/lib/time/use-viewer-time-zone";

export type ReviewBookingProps = {
  listing: {
    id: string;
    title: string;
    photoPath: string | null;
    pickupArea: string;
    ownerName: string | null;
    deliveryEnabled: boolean;
    installationOffered: boolean;
    /** Booked or owner-blocked days, and the longest rental (server config). */
    blockedRanges: { startsOn: string; endsOn: string }[];
    maxRentalDays: number;
  };
  startDate: string;
  endDate: string;
  quantity: number;
  initialHandoff: Handoff;
};

const ZIP_RE = /^\d{5}$/;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const card = "flex flex-col gap-4 rounded-lg border border-border bg-card p-5";

function signed(cents: number): string {
  return cents < 0 ? `−${formatCents(-cents)}` : formatCents(cents);
}

function PriceSummary({ quote }: { quote: Quote }) {
  return (
    <dl className="flex flex-col gap-2">
      {quote.lines.map((line) => (
        <div key={line.kind} className="flex items-start justify-between gap-3">
          <dt className="flex flex-col">
            <span className="text-body-md text-foreground">{line.label}</span>
            {line.detail ? (
              <span className="text-label-sm text-muted-foreground">{line.detail}</span>
            ) : null}
          </dt>
          <dd
            className={
              line.amountCents < 0
                ? "text-body-md text-success-foreground tabular-nums"
                : "text-body-md text-foreground tabular-nums"
            }
          >
            {signed(line.amountCents)}
          </dd>
        </div>
      ))}
      <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
        <dt className="text-title-md text-foreground">Due today</dt>
        <dd className="text-price-lg text-foreground tabular-nums" data-testid="review-total">
          {formatCents(quote.total.amountCents)}
        </dd>
      </div>
    </dl>
  );
}

function SlotPicker({
  label,
  slots,
  value,
  onChange,
}: {
  label: string;
  slots: DeliverySlot[];
  value: string | null;
  onChange: (id: string) => void;
}) {
  const id = useId();
  const viewerTz = useViewerTimeZone();
  if (slots.length === 0) {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-label-md text-foreground">{label}</p>
        <p className="text-body-md text-muted-foreground">
          The owner hasn&apos;t opened delivery windows for this day. Try other dates or pickup.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p id={id} className="text-label-md text-foreground">
        {label}
      </p>
      <RadioCardGroup
        aria-labelledby={id}
        value={value ?? ""}
        onValueChange={onChange}
        className="grid-cols-1 sm:grid-cols-3"
      >
        {slots.map((s) => (
          <RadioCard
            key={s.id}
            value={s.id}
            title={formatWindow(s.windowStart, s.windowEnd, { tz: s.timezone, viewerTz, date: s.date })}
            disabled={s.full}
            unavailableLabel="Full"
            className="p-3"
          />
        ))}
      </RadioCardGroup>
    </div>
  );
}

/**
 * Booking review (screens 04 pickup and 05 delivery, one responsive page). Every amount comes
 * from POST /api/quote with the selected extras; this component only formats and collects input.
 */
export function ReviewBookingView({
  listing,
  startDate: initialStart,
  endDate: initialEnd,
  quantity,
  initialHandoff,
}: ReviewBookingProps) {
  const ids = useId();
  const [dates, setDates] = useState({ start: initialStart, end: initialEnd });
  const { start: startDate, end: endDate } = dates;
  const [handoff, setHandoff] = useState<Handoff>(
    initialHandoff === "delivery" && listing.deliveryEnabled ? "delivery" : "pickup",
  );
  const [deliveryType, setDeliveryType] = useState<DeliveryType>("both_ways");
  const [street, setStreet] = useState("");
  const [unit, setUnit] = useState("");
  const [zip, setZip] = useState("");
  // Advisory answer from the address lookup (server-side, coordinates never reach the browser).
  const [outsideHint, setOutsideHint] = useState(false);
  const [dropOffSlot, setDropOffSlot] = useState<string | null>(null);
  const [returnSlot, setReturnSlot] = useState<string | null>(null);
  const [pickupWin, setPickupWin] = useState<string | null>(null);
  const [returnWin, setReturnWin] = useState<string | null>(null);
  const [installation, setInstallation] = useState(false);
  const [protection, setProtection] = useState(false);

  function changeDates(start: string, end: string) {
    if (!start || !end) return;
    setDates({ start, end });
    // Slots and windows belong to the old days.
    setDropOffSlot(null);
    setReturnSlot(null);
    setPickupWin(null);
    setReturnWin(null);
    const url = new URL(window.location.href);
    url.searchParams.set("start", start);
    url.searchParams.set("end", end);
    window.history.replaceState(window.history.state, "", url);
  }

  const availability = useAvailability(listing.id, quantity);
  const isDelivery = handoff === "delivery";
  const needsDropOff = isDelivery && deliveryType !== "return_pickup";
  const needsReturn = isDelivery && deliveryType !== "drop_off";
  const installationAllowed = listing.installationOffered && needsDropOff;
  // The legs the renter handles themselves (the owner delivers the others).
  const selfPickup = !isDelivery || deliveryType === "return_pickup";
  const selfReturn = !isDelivery || deliveryType === "drop_off";
  const debouncedZip = useDebounced(zip.trim(), 300);
  const zipComplete = ZIP_RE.test(debouncedZip);

  const request: QuoteRequest = useMemo(
    () => ({
      listingId: listing.id,
      startDate,
      endDate,
      quantity,
      handoff,
      extras: isDelivery
        ? {
            deliveryType,
            ...(zipComplete ? { deliveryZip: debouncedZip } : {}),
            installation: installation && installationAllowed,
            protection,
          }
        : { protection },
    }),
    [
      listing.id,
      startDate,
      endDate,
      quantity,
      handoff,
      isDelivery,
      deliveryType,
      zipComplete,
      debouncedZip,
      installation,
      installationAllowed,
      protection,
    ],
  );
  const q = useQuote(request);
  const quote = q.data?.kind === "quote" ? q.data.quote : null;
  const rejection = q.data?.kind === "rejected" ? q.data.error : null;
  const settled = !q.isPlaceholderData && !q.isFetching && !q.isError;

  const slotsQuery = useDeliverySlots(listing.id, startDate, endDate, isDelivery);
  const slots = slotsQuery.data ?? [];
  const dropOffSlots = slots.filter((s) => s.date === startDate);
  const returnSlots = slots.filter((s) => s.date === endDate);

  // A window that filled up (or vanished) since it was picked is cleared.
  useEffect(() => {
    if (!slotsQuery.data) return;
    const ok = (id: string | null) => slotsQuery.data.some((s) => s.id === id && !s.full);
    if (dropOffSlot && !ok(dropOffSlot)) setDropOffSlot(null);
    if (returnSlot && !ok(returnSlot)) setReturnSlot(null);
  }, [slotsQuery.data, dropOffSlot, returnSlot]);

  const pickupQ = usePickupSlots(listing.id, startDate, selfPickup);
  const returnQ = usePickupSlots(listing.id, endDate, selfReturn);
  // A window that filled up (or vanished) since it was picked is cleared.
  useEffect(() => {
    const open = (q: typeof pickupQ, v: string | null) => q.data?.slots.some((x) => x.start === v && !x.full);
    if (pickupWin && pickupQ.data && !open(pickupQ, pickupWin)) setPickupWin(null);
    if (returnWin && returnQ.data && !open(returnQ, returnWin)) setReturnWin(null);
  }, [pickupQ, returnQ, pickupWin, returnWin]);
  const pickupMissing = selfPickup && (pickupQ.isPending || windowMissing(pickupQ.data, pickupWin));
  const returnMissing = selfReturn && (returnQ.isPending || windowMissing(returnQ.data, returnWin));
  const windowsReady = !pickupMissing && !returnMissing && !pickupQ.isError && !returnQ.isError;
  const hasPickupWindows =
    (selfPickup && pickupQ.data?.configured === true) || (selfReturn && returnQ.data?.configured === true);

  const booking = useCreateBooking();
  const checkout = useStartCheckout();
  const submitError = booking.error;
  const priceChange =
    submitError instanceof BookingRejected && submitError.code === "price_changed" &&
    typeof submitError.details?.quoteTotalCents === "number" &&
    typeof submitError.details.newTotalCents === "number"
      ? {
          quoteTotalCents: submitError.details.quoteTotalCents,
          newTotalCents: submitError.details.newTotalCents,
        }
      : null;

  function pay(bookingId: string) {
    checkout.mutate(bookingId, {
      onSuccess: ({ url }) => window.location.assign(url),
    });
  }

  const zipError =
    zip.trim() && !ZIP_RE.test(zip.trim())
      ? "Enter a 5-digit ZIP code."
      : rejection?.error === "unknown_zip" || rejection?.error === "outside_delivery_area"
        ? rejection.message
        : undefined;
  const zipSuccess =
    isDelivery && zipComplete && quote && !zipError ? "Inside the delivery area" : undefined;

  const addressReady = street.trim().length >= 3 && ZIP_RE.test(zip.trim());
  const slotsReady =
    (!needsDropOff || dropOffSlot !== null) && (!needsReturn || returnSlot !== null);
  const canContinue =
    quote !== null &&
    settled &&
    (!isDelivery || (addressReady && slotsReady && zipComplete)) &&
    windowsReady &&
    !booking.isPending;

  function submit(acceptedTotalCents?: number) {
    if (!canContinue || !quote) return;
    const body: CreateBookingRequest = {
      listingId: listing.id,
      startDate,
      endDate,
      quantity,
      quoteTotalCents: acceptedTotalCents ?? quote.total.amountCents,
      handoff,
      protection,
      ...(selfPickup && pickupWin ? { pickupSlot: pickupWin } : {}),
      ...(selfReturn && returnWin ? { returnSlot: returnWin } : {}),
      ...(isDelivery
        ? {
            installation: installation && installationAllowed,
            delivery: {
              type: deliveryType,
              street: street.trim(),
              ...(unit.trim() ? { unit: unit.trim() } : {}),
              zip: zip.trim(),
              ...(needsDropOff && dropOffSlot ? { dropOffSlotId: dropOffSlot } : {}),
              ...(needsReturn && returnSlot ? { returnSlotId: returnSlot } : {}),
            },
          }
        : {}),
    };
    booking.mutate(body, {
      onSuccess: (created) => pay(created.booking.id),
      onError: (err) => {
        if (err instanceof BookingRejected && err.code === "slot_full") void slotsQuery.refetch();
        if (err instanceof BookingRejected && err.code.startsWith("pickup_slot")) {
          void pickupQ.refetch();
          void returnQ.refetch();
        }
      },
    });
  }

  if (booking.data) {
    const bookingId = booking.data.booking.id;
    const held = <LocalTime iso={booking.data.booking.expiresAt} variant="time" />;
    const failed = checkout.isError;
    return (
      <section
        aria-labelledby={`${ids}-held`}
        aria-busy={!failed}
        className={`${card} mx-auto max-w-xl items-start`}
      >
        <CalendarClock aria-hidden="true" className="size-8 text-primary" />
        <h1 id={`${ids}-held`} className="text-headline-md text-foreground">
          Your booking is held
        </h1>
        <p className="text-body-lg text-foreground" data-testid="hold-message">
          We&apos;re holding {listing.title} for you until {held}.
        </p>
        <p className="text-body-md text-muted-foreground">
          Total {formatCents(booking.data.quote.total.amountCents)} · reference{" "}
          <span className="font-mono">{booking.data.booking.publicCode ?? bookingId.slice(0, 8)}</span>
        </p>
        {failed ? (
          <>
            <Banner
              tone="error"
              title="We couldn't open payment"
              description={
                checkout.error instanceof BookingRejected
                  ? checkout.error.message
                  : "Check your connection and try again."
              }
            />
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => pay(bookingId)}>
                <Lock aria-hidden="true" />
                Try payment again
              </Button>
              <Button asChild variant="secondary">
                <Link href={`/listings/${listing.id}`}>Back to the listing</Link>
              </Button>
            </div>
          </>
        ) : (
          <p className="flex items-center gap-2 text-body-md text-foreground">
            <Spinner label="Opening payment" />
            Taking you to secure payment…
          </p>
        )}
      </section>
    );
  }

  const deliveryOffer = quote?.offers.delivery ?? null;
  const plus = (cents: number | undefined) =>
    cents === undefined ? undefined : `+${formatCents(cents)}`;

  let summary: React.ReactNode;
  if (q.isError) {
    summary = (
      <ErrorState
        className="py-6"
        title="We couldn't get a price"
        description="Check your connection and try again."
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
      />
    );
  } else if (quote) {
    summary = <PriceSummary quote={quote} />;
  } else if (rejection) {
    summary = (
      <Banner
        tone="warning"
        title="This booking can't be priced"
        description={rejection.message}
        action={
          <Button asChild variant="secondary" size="sm">
            <Link href={`/listings/${listing.id}`}>Change dates</Link>
          </Button>
        }
      />
    );
  } else {
    summary = (
      <div className="flex flex-col gap-2">
        <Spinner label="Calculating price" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-4/5" />
        <Skeleton className="h-7 w-full" />
      </div>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-3 lg:gap-8">
      <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
        <Link href={`/listings/${listing.id}`} className="inline-flex min-h-11 items-center text-label-lg font-semibold text-primary hover:underline">
          ← Back to listing
        </Link>
        <div>
          <h1 className="text-headline-md text-foreground">Confirm and pay</h1>
          <p className="text-body-md text-muted-foreground">
            {listing.title}{listing.ownerName ? ` from ${listing.ownerName}` : ""}
          </p>
        </div>

        <section aria-label="Item" className={`${card} flex-row flex-wrap items-center`}>
          <h2 className="basis-full text-title-lg text-foreground">Your rental</h2>
          <div className="relative size-16 shrink-0 overflow-hidden rounded-md bg-surface-high">
            <ImageWithFallback
              src={listing.photoPath}
              alt=""
              fill
              sizes="64px"
              className="object-cover"
            />
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <p className="text-title-md text-foreground">{listing.title}</p>
            <p className="text-body-md text-muted-foreground" data-testid="review-dates">
              {formatDateSpan(startDate, endDate)} · {quantity} {quantity === 1 ? "unit" : "units"}
            </p>
            {listing.ownerName ? (
              <p className="text-label-sm text-muted-foreground">Owner: {listing.ownerName}</p>
            ) : null}
          </div>
          <Button asChild variant="link">
            <Link href={`/listings/${listing.id}`} aria-label="Change dates or quantity">
              Change
            </Link>
          </Button>
          <div className="flex basis-full flex-col gap-1">
            <label htmlFor={`${ids}-dates`} className="text-label-md text-muted-foreground">
              Dates
            </label>
            <DateRangePicker
              id={`${ids}-dates`}
              start={startDate}
              end={endDate}
              onChange={changeDates}
              blockedRanges={availability.data ?? listing.blockedRanges}
              checking={availability.isFetching}
              onOpen={() => void availability.refetch()}
              maxDays={listing.maxRentalDays}
            />
          </div>
        </section>

        <section aria-labelledby={`${ids}-handoff`} className={card}>
          <h2 id={`${ids}-handoff`} className="text-title-lg text-foreground">
            Handoff
          </h2>
          <RadioCardGroup
            aria-labelledby={`${ids}-handoff`}
            value={handoff}
            onValueChange={(v) => {
              setHandoff(v as Handoff);
              if (v === "pickup") setInstallation(false);
            }}
            className="grid-cols-1 sm:grid-cols-2"
          >
            <RadioCard
              value="pickup"
              icon={<MapPin />}
              title="Pickup"
              description={`Free · ${listing.pickupArea}. The exact address is shared after booking.`}
            />
            <RadioCard
              value="delivery"
              icon={<Truck />}
              title="Delivery"
              description={
                deliveryOffer ? `From ${formatCents(deliveryOffer.tripFeeCents)} a trip` : undefined
              }
              disabled={!listing.deliveryEnabled}
              unavailableLabel="Not offered by this owner"
            />
          </RadioCardGroup>
        </section>

        {hasPickupWindows ? (
          <section aria-labelledby={`${ids}-pickup-windows`} className={card} data-testid="pickup-windows">
            <div className="flex flex-col gap-1">
              <h2 id={`${ids}-pickup-windows`} className="text-title-lg text-foreground">
                Pickup and return windows
              </h2>
              <p className="text-body-md text-muted-foreground">
                Choose when you&apos;ll meet the owner. Times are in the listing&apos;s time zone.
              </p>
            </div>
            {selfPickup ? (
              <PickupWindowPicker
                label="Pickup window"
                query={pickupQ}
                value={pickupWin}
                onChange={setPickupWin}
                testId="pickup-window-picker"
              />
            ) : null}
            {selfReturn ? (
              <PickupWindowPicker
                label="Return window"
                query={returnQ}
                value={returnWin}
                onChange={setReturnWin}
                after={startDate === endDate ? pickupWin : null}
                testId="return-window-picker"
              />
            ) : null}
          </section>
        ) : null}

        {isDelivery ? (
          <>
            <section aria-labelledby={`${ids}-dtype`} className="flex flex-col gap-3">
              <h2 id={`${ids}-dtype`} className="text-title-lg text-foreground">
                Delivery
              </h2>
              <RadioCardGroup
                aria-labelledby={`${ids}-dtype`}
                value={deliveryType}
                onValueChange={(v) => {
                  setDeliveryType(v as DeliveryType);
                  if (v === "return_pickup") setInstallation(false);
                }}
                className="grid-cols-1"
              >
                <RadioCard
                  value="both_ways"
                  title="Both ways"
                  description={
                    deliveryOffer?.roundTripDiscountBps
                      ? `Drop-off and return pickup · ${formatBps(deliveryOffer.roundTripDiscountBps)} round-trip discount`
                      : "Drop-off and return pickup"
                  }
                  meta={plus(deliveryOffer?.bothWaysCents)}
                />
                <RadioCard
                  value="drop_off"
                  title="Drop-off only"
                  description="The owner delivers; you return the item yourself."
                  meta={plus(deliveryOffer?.dropOffCents)}
                />
                <RadioCard
                  value="return_pickup"
                  title="Return pickup only"
                  description="You pick up; the owner collects at the end."
                  meta={plus(deliveryOffer?.returnPickupCents)}
                />
              </RadioCardGroup>
            </section>

            <section aria-labelledby={`${ids}-address`} className={card}>
              <h2 id={`${ids}-address`} className="text-title-lg text-foreground">
                Delivery address
              </h2>
              <FormField
                label="Street address"
                required
                warning={outsideHint && !zipError ? "This address may be outside the owner's delivery area." : undefined}
              >
                {(control) => (
                  <AddressAutocomplete
                    {...control}
                    kind="address"
                    listingId={listing.id}
                    value={street}
                    onValueChange={(text) => {
                      setStreet(text);
                      setOutsideHint(false);
                    }}
                    onSelect={(place) => {
                      setStreet(place.street || street);
                      if (place.zip) setZip(place.zip);
                      setOutsideHint(place.withinDeliveryArea === false);
                    }}
                  />
                )}
              </FormField>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Apt / Suite" optional>
                  {(control) => (
                    <Input
                      {...control}
                      autoComplete="address-line2"
                      value={unit}
                      onChange={(e) => setUnit(e.target.value)}
                    />
                  )}
                </FormField>
                <FormField label="ZIP code" required error={zipError} success={zipSuccess}>
                  {(control) => (
                    <Input
                      {...control}
                      autoComplete="postal-code"
                      inputMode="numeric"
                      maxLength={5}
                      value={zip}
                      onChange={(e) => setZip(e.target.value)}
                    />
                  )}
                </FormField>
              </div>
            </section>

            <section aria-labelledby={`${ids}-windows`} className={card}>
              <div className="flex flex-col gap-1">
                <h2 id={`${ids}-windows`} className="text-title-lg text-foreground">
                  Guaranteed time windows
                </h2>
                <p className="text-body-md text-muted-foreground">
                  The owner arrives within your window. Full windows can&apos;t be picked.
                </p>
              </div>
              {slotsQuery.isError ? (
                <ErrorState
                  className="py-4"
                  title="We couldn't load delivery windows"
                  onRetry={() => void slotsQuery.refetch()}
                  retrying={slotsQuery.isFetching}
                />
              ) : slotsQuery.isPending ? (
                <Skeleton className="h-24 w-full" />
              ) : (
                <>
                  {needsDropOff ? (
                    <SlotPicker
                      label={`Drop-off window · ${formatShortDate(startDate)}`}
                      slots={dropOffSlots}
                      value={dropOffSlot}
                      onChange={setDropOffSlot}
                    />
                  ) : null}
                  {needsReturn ? (
                    <SlotPicker
                      label={`Return pickup window · ${formatShortDate(endDate)}`}
                      slots={returnSlots}
                      value={returnSlot}
                      onChange={setReturnSlot}
                    />
                  ) : null}
                </>
              )}
            </section>

            {listing.installationOffered ? (
              <section aria-label="Setup and installation" className={card}>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusPill icon={Wrench}>Provided by the owner</StatusPill>
                  {quote?.offers.installation ? (
                    <span className="text-label-md text-primary">
                      {plus(quote.offers.installation.amountCents)}
                    </span>
                  ) : null}
                </div>
                <SwitchField
                  label="Setup & installation"
                  description={
                    installationAllowed
                      ? "The owner sets the item up at your address on drop-off."
                      : "Available with a drop-off delivery."
                  }
                  checked={installation && installationAllowed}
                  disabled={!installationAllowed}
                  onCheckedChange={setInstallation}
                />
              </section>
            ) : null}
          </>
        ) : null}

        {quote?.offers.protection === null ? (
          <section aria-label="Damage liability" className={card}>
            <LiabilityNote liability={quote.liability} />
          </section>
        ) : (
          <section aria-label="Damage protection" className={card}>
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill icon={ShieldCheck} tone="success">
                Protection
              </StatusPill>
              {quote?.offers.protection ? (
                <span className="text-label-md text-primary">
                  {plus(quote.offers.protection.amountCents)}
                </span>
              ) : null}
            </div>
            <SwitchField
              label="Damage protection"
              description={
                quote?.offers.protection
                  ? `Covers accidental damage up to ${formatCents(quote.offers.protection.coverageCents)} during your rental.`
                  : "Covers accidental damage during your rental."
              }
              checked={protection}
              onCheckedChange={setProtection}
            />
            {quote ? <LiabilityNote liability={quote.liability} /> : null}
          </section>
        )}
        {quote ? (
          <p className="rounded-lg bg-surface-low p-4 text-body-md text-muted-foreground">
            <strong>Cancellation:</strong> Free cancellation until {formatShortDate(quote.policy.freeCancellationBy)}.
          </p>
        ) : null}
      </div>

      <aside aria-label="Price summary" className="lg:sticky lg:top-24 lg:self-start">
        <div className="flex flex-col gap-5 rounded-lg border border-border bg-card p-5 shadow-raised">
          <h2 className="text-title-lg text-foreground">Price</h2>
          <div aria-live="polite" aria-busy={q.isFetching}>
            {summary}
          </div>
          {quote ? (
            <Banner
              tone="warning"
              icon={ShieldCheck}
              title={`${quote.hold.label} ${formatCents(quote.hold.amountCents)} · not charged today`}
              description={`Placed ${quote.policy.holdLeadHours} hours before pickup and released when the item comes back in good condition.`}
            />
          ) : null}
          {priceChange ? (
            <div role="alert" aria-live="assertive" className="flex flex-col gap-3 rounded-md border border-warning/40 bg-warning/10 p-4">
              <p className="text-title-md text-foreground">
                The price changed from {formatCents(priceChange.quoteTotalCents)} to{" "}
                {formatCents(priceChange.newTotalCents)}.
              </p>
              <p className="text-body-md text-muted-foreground">
                Confirm the updated total to continue to payment, or go back to review your booking.
              </p>
              <div className="flex flex-wrap gap-3">
                <Button size="sm" onClick={() => submit(priceChange.newTotalCents)} disabled={!canContinue}>
                  Confirm
                </Button>
                <Button size="sm" variant="secondary" onClick={() => booking.reset()}>
                  Back
                </Button>
              </div>
            </div>
          ) : submitError ? (
            <Banner
              tone="error"
              title={
                submitError instanceof BookingRejected
                  ? submitError.message
                  : "We couldn't book this. Try again."
              }
              action={
                submitError instanceof BookingRejected && submitError.code === "unpaid_balance" ? <PayNowLink /> : undefined
              }
            />
          ) : null}
          <StickyActionBar label="Booking actions">
            <div className="flex items-center justify-between gap-4 lg:flex-col lg:items-stretch">
              <div className="flex flex-col lg:hidden">
                <span className="text-label-sm text-muted-foreground">Due today</span>
                <span className="text-price-lg text-foreground tabular-nums">
                  {quote ? formatCents(quote.total.amountCents) : "—"}
                </span>
              </div>
              <Button size="lg" disabled={!canContinue || Boolean(priceChange)} onClick={() => submit()} className="lg:w-full">
                {booking.isPending ? <Spinner label="Holding your booking" /> : null}
                Continue to payment
              </Button>
              <p className="hidden items-center justify-center gap-2 text-label-md text-muted-foreground lg:flex">
                <Lock aria-hidden="true" className="size-4" />
                {quote
                  ? `Dates are held for ${quote.holdMinutes} minutes while you pay`
                  : "Dates are held while you pay"}
              </p>
            </div>
          </StickyActionBar>
        </div>
      </aside>
    </div>
  );
}
