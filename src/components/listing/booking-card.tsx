"use client";

import { MapPin, Truck } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { StickyActionBar } from "@/components/layout/sticky-action-bar";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { ErrorState } from "@/components/ui/error-state";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { RadioCard, RadioCardGroup } from "@/components/ui/radio-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import type { DateRange, Handoff, Quote, QuoteErrorBody, QuoteRequest } from "@/lib/quote/schema";
import { useAvailability } from "@/lib/queries/use-availability";
import { useQuote } from "@/lib/queries/use-quote";
import { formatCents, formatDailyRate, formatMoney } from "@/lib/search/format";
import { formatRange, formatRentalSpan } from "./format-range";

export type BookingCardProps = {
  listingId: string;
  dailyRateCents: number;
  totalUnits: number;
  pickupArea: string;
  deliveryEnabled: boolean;
  tripFeeCents: number | null;
  holdAmountCents: number;
  /** Booked or owner-blocked days (server). */
  blockedRanges: DateRange[];
  /** Longest rental in days (config). */
  maxRentalDays: number;
  /** ISO date when the listing opens, only when that is still ahead ("Available from"). */
  availableFrom?: string | null;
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

function signedAmount(line: Quote["lines"][number]): string {
  if (line.amountCents < 0) return `−${formatCents(-line.amountCents)}`;
  return line.isFromPrice ? `from ${formatCents(line.amountCents)}` : formatCents(line.amountCents);
}

function QuoteBreakdown({ quote }: { quote: Quote }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-label-md text-foreground" data-testid="rental-span">
        {formatRentalSpan(quote.startDate, quote.endDate, quote.days)}
      </p>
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
                  ? "text-body-md text-success tabular-nums"
                  : "text-body-md text-foreground tabular-nums"
              }
            >
              {signedAmount(line)}
            </dd>
          </div>
        ))}
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <dt className="text-title-md text-foreground">{quote.total.label}</dt>
          <dd className="text-price-lg text-foreground tabular-nums" data-testid="quote-total">
            {formatCents(quote.total.amountCents)}
          </dd>
        </div>
      </dl>
      <p className="text-label-md text-muted-foreground">
        Final price is confirmed on the next page.
      </p>
    </div>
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
    return (
      <Banner tone="warning" title="Sold out for these dates" description="Try other dates." />
    );
  }
  if (error.error === "listing_not_found") {
    return <Banner tone="error" title="This listing is no longer available" />;
  }
  return null;
}

/** Booking card (screen 03). All prices come from POST /api/quote; this component only formats. */
export function BookingCard(props: BookingCardProps) {
  const { listingId, dailyRateCents, totalUnits, pickupArea, deliveryEnabled, tripFeeCents } =
    props;
  const headingId = useId();
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [quantityText, setQuantityText] = useState("1");
  const [handoff, setHandoff] = useState<Handoff>("pickup");

  const quantity = parseQuantity(useDebounced(quantityText, 300));
  const availability = useAvailability(listingId, quantity);
  const quantityInvalid = parseQuantity(quantityText) === null;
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
  const quantityError = quantityInvalid
    ? "Enter a whole number of at least 1."
    : rejection?.error === "insufficient_quantity" || rejection?.error === "invalid_request"
      ? rejection.message
      : undefined;
  // The quote holds for the units booked; before dates are picked we know one unit's hold.
  const holdCents = quote?.hold.amountCents ?? props.holdAmountCents;
  const holdSuffix = quote || totalUnits === 1 ? "" : " per unit";

  const bookHref = request
    ? `/book/${listingId}/review?${new URLSearchParams({
        start: request.startDate,
        end: request.endDate,
        qty: String(request.quantity),
        handoff: request.handoff,
      })}`
    : "";

  let estimate: React.ReactNode;
  if (request === null) {
    estimate = (
      <p className="text-body-md text-muted-foreground">Add your dates to see the total.</p>
    );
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
    estimate = <QuoteBreakdown quote={quote} />;
  } else if (rejection) {
    estimate = <Rejection error={rejection} />;
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-5 rounded-lg border border-border bg-card p-5 shadow-raised"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={headingId} className="text-title-lg text-foreground">
          Book this item
        </h2>
        <p className="text-price-md text-foreground">{formatDailyRate(dailyRateCents)}</p>
      </div>

      {props.availableFrom ? (
        <p className="rounded-md bg-surface-low px-3 py-2 text-body-md text-foreground" data-testid="available-from">
          Available from{" "}
          {new Date(`${props.availableFrom}T00:00:00Z`).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          })}
          . You can book ahead.
        </p>
      ) : null}

      <FormField label="Dates" required error={dateError}>
        {(control) => (
          <DateRangePicker
            {...control}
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

      <FormField
        label="Quantity"
        hint={totalUnits === 1 ? "This listing has one unit." : `${totalUnits} units listed`}
        error={quantityError}
      >
        {(control) =>
          totalUnits === 1 ? (
            <Input
              {...control}
              value="1"
              readOnly
              aria-readonly="true"
              className="bg-surface-low text-muted-foreground"
            />
          ) : (
            <NumberInput
              {...control}
              maxLength={3}
              value={quantityText}
              onValueChange={setQuantityText}
            />
          )
        }
      </FormField>

      <div className="flex flex-col gap-2">
        <p id={`${headingId}-handoff`} className="text-label-md text-foreground">
          Handoff
        </p>
        <RadioCardGroup
          value={handoff}
          onValueChange={(v) => setHandoff(v as Handoff)}
          aria-labelledby={`${headingId}-handoff`}
          className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2"
        >
          <RadioCard
            value="pickup"
            icon={<MapPin />}
            title="Pickup"
            description={`Free · ${pickupArea}`}
          />
          <RadioCard
            value="delivery"
            icon={<Truck />}
            title="Delivery"
            description={
              deliveryEnabled && tripFeeCents !== null
                ? `From ${formatMoney(tripFeeCents)}`
                : undefined
            }
            disabled={!deliveryEnabled}
            unavailableLabel="Not offered by this owner"
          />
        </RadioCardGroup>
      </div>

      <div aria-live="polite" aria-busy={updating} className="flex flex-col gap-2">
        <h3 className="sr-only">Estimate</h3>
        {estimate}
        {updating && outcome ? <Spinner label="Updating estimate" className="self-end" /> : null}
      </div>

      <p className="text-label-md text-muted-foreground">
        A refundable {formatCents(holdCents)}
        {holdSuffix} hold is placed on your card and released after return.
      </p>

      <StickyActionBar label="Booking actions">
        <div className="flex items-center justify-between gap-4">
          <div className="flex flex-col lg:hidden">
            {quote && canBook ? (
              <>
                <span className="text-price-lg text-foreground tabular-nums">
                  {formatCents(quote.total.amountCents)}
                </span>
                <span className="text-label-sm text-muted-foreground">Estimated total</span>
              </>
            ) : (
              <span className="text-price-lg text-foreground">
                {formatDailyRate(dailyRateCents)}
              </span>
            )}
          </div>
          {canBook ? (
            <Button asChild size="lg" className="lg:w-full">
              <Link href={bookHref}>Book instantly</Link>
            </Button>
          ) : (
            <Button size="lg" disabled className="lg:w-full">
              Book instantly
            </Button>
          )}
        </div>
      </StickyActionBar>
    </section>
  );
}
