"use client";

import { CircleCheck, Hand, LockKeyhole, MapPin, ShieldCheck, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { StickyActionBar } from "@/components/layout/sticky-action-bar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { NumberInput } from "@/components/ui/number-input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type {
  DateRange,
  DiscountTier,
  Handoff,
  Quote,
  QuoteErrorBody,
  QuoteRequest,
} from "@/lib/quote/schema";
import { useAvailability } from "@/lib/queries/use-availability";
import { useQuote } from "@/lib/queries/use-quote";
import { formatBps, formatCents, formatMoney } from "@/lib/search/format";
import { cn } from "@/lib/utils/cn";
import { formatRange } from "./format-range";

export type BookingCardProps = {
  listingId: string;
  dailyRateCents: number;
  totalUnits: number;
  pickupArea: string;
  deliveryEnabled: boolean;
  tripFeeCents: number | null;
  /** Owner's published tiers, used only for the top badge (never to compute money). */
  discountTiers: DiscountTier[];
  ratingAverage?: number | null;
  ratingCount?: number;
  ownerName?: string;
  /** Booked or owner-blocked days (server). */
  blockedRanges: DateRange[];
  /** Longest rental in days (config). */
  maxRentalDays: number;
  /** ISO date when the listing opens, only when that is still ahead ("Available from"). */
  availableFrom?: string | null;
  bookingMode: "instant" | "request";
};

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function parseQuantity(text: string): number | null {
  if (!/^\d+$/.test(text.trim())) return null;
  const n = Number(text);
  return n >= 1 ? n : null;
}

const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const ticketDate = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});
const asDate = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** "Wed, Mar 10" / "Add date". */
const dateLabel = (iso: string) => (iso ? ticketDate.format(asDate(iso)) : "Add date");

const daysLabel = (days: number) => `${days} ${days === 1 ? "day" : "days"}`;

/** Best published tier, used only as a badge; the quote decides the applied discount. */
function bestDiscount(tiers: DiscountTier[]): DiscountTier | null {
  return tiers.reduce<DiscountTier | null>(
    (best, tier) => (!best || tier.percentOffBps > best.percentOffBps ? tier : best),
    null,
  );
}

/** Hours are config; only the wording is local. */
function holdTiming(hours: number): string {
  if (hours % 24 === 0) {
    const days = hours / 24;
    return days === 1 ? "a day" : `${days} days`;
  }
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

function signedAmount(line: Quote["lines"][number]): string {
  if (line.amountCents < 0) return `−${formatCents(-line.amountCents)}`;
  return line.isFromPrice ? `from ${formatCents(line.amountCents)}` : formatCents(line.amountCents);
}

/** Collapsed by default: the total is the headline, line items are one tap away. */
function QuoteDetails({ quote }: { quote: Quote }) {
  return (
    <details className="border-t border-border pt-2" data-testid="quote-details">
      <summary className="flex cursor-pointer list-none items-baseline justify-between gap-3">
        <span className="text-title-md text-foreground" data-testid="rental-span">
          Total for {daysLabel(quote.days)}
        </span>
        <span className="text-price-lg text-foreground tabular-nums" data-testid="quote-total">
          {formatCents(quote.total.amountCents)}
        </span>
      </summary>
      <dl className="mt-2 flex flex-col gap-1">
        {quote.lines.map((line) => (
          <div key={line.kind} className="flex items-baseline justify-between gap-3">
            <dt className="text-body-md text-muted-foreground">{line.label}</dt>
            <dd
              className={cn(
                "text-body-md tabular-nums",
                line.amountCents < 0 ? "text-success" : "text-foreground",
              )}
            >
              {signedAmount(line)}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

function Rejection({ error }: { error: QuoteErrorBody }) {
  if (error.error === "dates_unavailable") {
    return (
      <Banner
        tone="warning"
        title="These dates aren't available"
        description={
          <>
            <span>Booked or blocked: </span>
            {(error.blockedRanges ?? []).map((r: DateRange) => formatRange(r)).join(", ")}.
            <span> Try different dates.</span>
          </>
        }
      />
    );
  }
  if (error.error === "sold_out") {
    return <Banner tone="warning" title="Sold out for these dates" description="Try other dates." />;
  }
  if (error.error === "listing_not_found") {
    return <Banner tone="error" title="This listing is no longer available" />;
  }
  return null;
}

/** Booking ticket (screen 03). Every amount and policy fact comes from POST /api/quote. */
export function BookingCard(props: BookingCardProps) {
  const { listingId, dailyRateCents, totalUnits, pickupArea, deliveryEnabled, tripFeeCents } =
    props;
  const headingId = useId();
  const pickupRef = useRef<HTMLButtonElement>(null);
  const deliveryRef = useRef<HTMLButtonElement>(null);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [quantityText, setQuantityText] = useState("1");
  const [handoff, setHandoff] = useState<Handoff>("pickup");

  const quantity = parseQuantity(useDebounced(quantityText, 300));
  const availability = useAvailability(listingId, quantity);
  const request: QuoteRequest | null =
    startDate && endDate && quantity !== null
      ? { listingId, startDate, endDate, quantity, handoff }
      : null;

  const q = useQuote(request);
  const outcome = request ? q.data : undefined;
  const quote = outcome?.kind === "quote" ? outcome.quote : null;
  const rejection = outcome?.kind === "rejected" ? outcome.error : null;
  const updating = request !== null && q.isFetching;
  const settled = request !== null && !q.isPlaceholderData && !q.isFetching && !q.isError;
  const canBook = settled && quote !== null;

  const dateError = rejection?.error === "invalid_dates" ? rejection.message : undefined;
  const quantityError =
    rejection?.error === "insufficient_quantity" || rejection?.error === "invalid_request"
      ? rejection.message
      : undefined;
  const maxUnits = Math.max(
    1,
    Math.min(totalUnits, quote?.unitsAvailable ?? rejection?.unitsAvailable ?? totalUnits),
  );
  const enteredUnits = parseQuantity(quantityText) ?? 1;

  function changeQuantity(text: string) {
    if (text === "") {
      setQuantityText("");
      return;
    }
    const n = parseQuantity(text);
    if (n === null) return;
    setQuantityText(String(Math.min(n, maxUnits)));
  }

  const bookHref = request
    ? `/book/${listingId}/review?${new URLSearchParams({
        start: request.startDate,
        end: request.endDate,
        qty: String(request.quantity),
        handoff: request.handoff,
      })}`
    : "";

  const discount = bestDiscount(props.discountTiers);
  const ratingLine =
    props.ratingCount && props.ratingAverage != null
      ? `★ ${props.ratingAverage.toFixed(1)} · ${props.ratingCount} ${props.ratingCount === 1 ? "rental" : "rentals"}${props.ownerName ? ` · ${props.ownerName}` : ""}`
      : (props.ownerName ?? "New listing");

  let estimate: React.ReactNode;
  if (request === null) {
    estimate = <p className="text-body-md text-muted-foreground">Pick your dates to see the total.</p>;
  } else if (q.isError) {
    estimate = (
      <ErrorState
        className="py-6"
        title="We couldn't get a price"
        description="Check your connection and try again."
        onRetry={() => void q.refetch()}
        retrying={q.isFetching}
      />
    );
  } else if (!outcome) {
    estimate = (
      <div className="flex flex-col gap-2">
        <Spinner label="Calculating estimate" />
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-4/5" />
        <Skeleton className="h-7 w-full" />
      </div>
    );
  } else if (quote) {
    estimate = <QuoteDetails quote={quote} />;
  } else if (rejection) {
    estimate = <Rejection error={rejection} />;
  }

  const dateTrigger = (
    <button
      type="button"
      className="grid min-h-12 w-full grid-cols-2 overflow-hidden rounded-md border border-border text-left hover:bg-surface-low"
    >
      <span className="flex flex-col gap-0.5 px-3 py-1.5">
        <span className="text-label-sm text-muted-foreground">Pickup</span>
        <span className="text-title-md text-foreground tabular-nums" data-testid="date-range-value">
          {dateLabel(startDate)}
        </span>
      </span>
      <span className="flex flex-col gap-0.5 border-l border-border px-3 py-1.5">
        <span className="text-label-sm text-muted-foreground">Return</span>
        <span className="text-title-md text-foreground tabular-nums">{dateLabel(endDate)}</span>
      </span>
    </button>
  );

  const ctaLabel =
    quote && canBook ? (props.bookingMode === "request" ? "Request to book" : "Book now") : "Add dates to see total";

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 shadow-raised"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 id={headingId} className="sr-only">
            Book this item
          </h2>
          <p className="flex items-baseline gap-1 text-price-lg text-foreground">
            {formatMoney(dailyRateCents)}
            <span className="text-label-md text-muted-foreground">/ day</span>
          </p>
          <p className="text-label-sm text-muted-foreground">{ratingLine}</p>
        </div>
        <p className="inline-flex w-fit items-center gap-1.5 rounded-full bg-selected px-2.5 py-1 text-label-sm font-semibold text-primary">
          {props.bookingMode === "request" ? (
            <Hand aria-hidden="true" className="size-3.5" />
          ) : (
            <Zap aria-hidden="true" className="size-3.5" />
          )}
          {props.bookingMode === "request" ? "Request to book" : "Instant book"}
        </p>
        {discount ? (
          <span
            className="shrink-0 rounded-full bg-success-container px-2 py-0.5 text-label-sm text-success"
            data-testid="discount-badge"
          >
            {formatBps(discount.percentOffBps)} off {discount.minDays}+ days
          </span>
        ) : null}
      </div>

      {props.availableFrom ? (
        <p
          className="rounded-md bg-surface-low px-2 py-1.5 text-label-md text-foreground"
          data-testid="available-from"
        >
          Available from{" "}
          {new Date(`${props.availableFrom}T00:00:00Z`).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          })}
          . You can book ahead.
        </p>
      ) : null}

      {/* A button trigger can't take aria-required; the disabled CTA conveys the requirement. */}
      <FormField label="Rental dates" error={dateError}>
        {(control) => (
          <DateRangePicker
            {...control}
            trigger={dateTrigger}
            start={startDate}
            end={endDate}
            blockedRanges={availability.data ?? props.blockedRanges}
            checking={availability.isFetching}
            onOpen={() => void availability.refetch()}
            maxDays={props.maxRentalDays}
            placeholder="Add pickup and return dates"
            onChange={(s, e) => {
              setStartDate(s);
              setEndDate(e);
            }}
          />
        )}
      </FormField>

      {totalUnits > 1 ? (
        <FormField
          label="Quantity"
          hint={
            quote || rejection
              ? `${maxUnits} available on these dates`
              : `${totalUnits} units listed`
          }
          error={quantityError}
        >
          {(control) => (
            <div className="inline-flex items-center rounded-full border border-border">
              <button
                type="button"
                aria-label="One fewer"
                disabled={enteredUnits <= 1}
                onClick={() => setQuantityText(String(Math.max(1, enteredUnits - 1)))}
                className="flex size-8 items-center justify-center rounded-full text-title-md text-foreground disabled:text-muted-foreground hover:bg-surface-low"
              >
                −
              </button>
              <NumberInput
                {...control}
                maxLength={3}
                value={quantityText}
                onValueChange={changeQuantity}
                className="min-h-8 w-10 border-0 bg-transparent text-center shadow-none"
              />
              <button
                type="button"
                aria-label="One more"
                disabled={enteredUnits >= maxUnits}
                onClick={() => setQuantityText(String(Math.min(maxUnits, enteredUnits + 1)))}
                className="flex size-8 items-center justify-center rounded-full text-title-md text-foreground disabled:text-muted-foreground hover:bg-surface-low"
              >
                +
              </button>
            </div>
          )}
        </FormField>
      ) : null}

      {deliveryEnabled ? (
        <div className="flex flex-col gap-1">
          <p id={`${headingId}-handoff`} className="text-label-md text-foreground">
            How you get it
          </p>
          <div
            role="radiogroup"
            aria-labelledby={`${headingId}-handoff`}
            className="grid grid-cols-2 gap-1 rounded-md bg-surface-low p-1"
          >
            {(
              [
                { value: "pickup", title: "Pickup", detail: `Free · ${pickupArea}` },
                {
                  value: "delivery",
                  title: "Delivery",
                  detail:
                    tripFeeCents !== null
                      ? `From ${formatMoney(tripFeeCents)} · drop-off and pickup`
                      : "Drop-off and pickup",
                },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                ref={option.value === "pickup" ? pickupRef : deliveryRef}
                type="button"
                role="radio"
                aria-checked={handoff === option.value}
                tabIndex={handoff === option.value ? 0 : -1}
                onClick={() => setHandoff(option.value)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                  event.preventDefault();
                  const next: Handoff = option.value === "pickup" ? "delivery" : "pickup";
                  setHandoff(next);
                  (next === "pickup" ? pickupRef : deliveryRef).current?.focus();
                }}
                className={cn(
                  "rounded-md px-2 py-1 text-left",
                  handoff === option.value && "bg-card shadow-segment",
                )}
              >
                <span className="block text-title-md text-foreground">{option.title}</span>
                <span className="block text-label-sm text-muted-foreground">{option.detail}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <p className="flex items-start gap-2 text-label-md text-muted-foreground">
          <MapPin aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          <span>
            <span className="text-title-md text-foreground">Pickup {/^near\b/i.test(pickupArea ?? "") ? `n${String(pickupArea).slice(1)}` : `near ${pickupArea}`}</span> · free ·
            you choose a time next
          </span>
        </p>
      )}

      <div aria-live="polite" aria-busy={updating} className="flex flex-col gap-1">
        <h3 className="sr-only">Estimate</h3>
        {estimate}
        {updating && outcome ? <Spinner label="Updating estimate" className="self-end" /> : null}
      </div>

      {quote ? (
        <ul className="flex flex-col gap-1 text-label-sm text-muted-foreground">
          <li className="flex items-start gap-2">
            <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>Free cancellation until {shortDate.format(asDate(quote.policy.freeCancellationBy))}</span>
          </li>
          <li className="flex items-start gap-2">
            <ShieldCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>
              A {formatCents(quote.hold.amountCents)} security hold is placed{" "}
              {holdTiming(quote.policy.holdLeadHours)} before pickup and released after return. It
              isn&apos;t a charge.
            </span>
          </li>
          <li className="flex items-start gap-2">
            <LockKeyhole aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
            <span>
              {props.bookingMode === "request"
                ? "Your card is authorized, not charged, unless the owner accepts."
                : "You won't be charged until you confirm on the secure checkout page."}
            </span>
          </li>
        </ul>
      ) : null}

      <StickyActionBar label="Booking actions">
        {canBook ? (
          <Button asChild size="md" className="w-full">
            <Link href={bookHref}>{ctaLabel}</Link>
          </Button>
        ) : (
          <Button size="md" disabled className="w-full">
            {ctaLabel}
          </Button>
        )}
      </StickyActionBar>
    </section>
  );
}
