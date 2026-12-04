import { formatBps, formatCents } from "@/lib/search/format";
import type {
  DeliveryType,
  Handoff,
  Quote,
  QuoteErrorBody,
  QuoteExtras,
  QuoteInputs,
  QuoteLine,
  TaxBase,
} from "./schema";

/**
 * Quote engine: pure, deterministic money math for a rental estimate. All amounts are integer
 * cents; rates are basis points (1 bps = 0.01%). Every value comes from `QuoteInputs`, which the
 * server reads from config tables (platform_config, listing_pricing, listing_discount_tiers,
 * listing_handoff). Nothing here is hard-coded.
 *
 * ROUNDING RULES
 * 1. Rental subtotal = daily rate × units × days. Exact (integers), no rounding.
 * 2. Every percentage (discount, service fee, tax) is rounded ONCE, to the nearest cent, with
 *    halves rounded up (away from zero; all bases are non-negative). See `applyBps`.
 * 3. Each line is rounded on its own; the total is the sum of the rounded lines, so the lines
 *    shown always add up exactly to the total.
 * 4. The discount comes off the rental subtotal. The service fee is charged on the rental after
 *    the discount. Tax is charged on the base chosen by `platform_config.tax_base`; protection
 *    and installation join the base only if `tax_includes_protection` / `_installation` say so.
 * 5. Delivery: without `extras.deliveryType` (listing card) it is a "from" price, one trip. With a
 *    type it is firm: drop-off or return pickup = 1 trip, both ways = 2 trips minus the owner's
 *    round-trip discount (if any, rounded once on the two-trip amount). Never per unit or day.
 * 6. Installation is the owner's flat fee, once per booking, and needs a drop-off leg.
 *    Protection (off by default) is offered only while `protection_offered` is on and the
 *    declared item value is above the deductible. Price: `rental_bps` = protection_rate_bps of
 *    the rental after discount; `item_value_bps` = max(protection_item_value_bps of the item
 *    value, protection_min_cents).
 * 6b. Service fee = max(service_fee_bps of the rental after discount, service_fee_min_cents).
 * 7. The refundable hold is returned separately and is never added to the total.
 *
 * DAYS: return date − pickup date, minimum 1. Nov 25 → Nov 26 is 1 day, a same-day return is
 * 1 day, Mar 10 → Mar 17 is 7 days. For availability the item is out from pickup up to (not
 * including) the return date; see public.rental_last_day in the migrations.
 */

const BPS_DENOMINATOR = BigInt(10_000);
const HALF = BigInt(5_000);
const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;

/**
 * amount × bps / 10 000, rounded half up to a whole cent. BigInt keeps very large rentals exact
 * (Number loses precision above 2^53).
 */
export function applyBps(amountCents: number, bps: number): number {
  if (amountCents < 0 || bps < 0) throw new RangeError("applyBps expects non-negative inputs");
  return Number((BigInt(amountCents) * BigInt(bps) + HALF) / BPS_DENOMINATOR);
}

const toUtcMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

/** Billable days: return date − pickup date, minimum 1 (same-day return = 1 day). */
export function rentalDays(startDate: string, endDate: string): number {
  return Math.max(1, Math.round((toUtcMs(endDate) - toUtcMs(startDate)) / MS_PER_DAY));
}

export function addDays(iso: string, days: number): string {
  return new Date(toUtcMs(iso) + days * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Calendar date `hours` before pickup, in UTC (config hours are whole numbers). */
export function subtractHours(iso: string, hours: number): string {
  return new Date(toUtcMs(iso) - hours * MS_PER_HOUR).toISOString().slice(0, 10);
}

/** The highest tier whose `minDays` the rental reaches, or null. */
export function pickDiscountTier<T extends { minDays: number }>(
  tiers: T[],
  days: number,
): T | null {
  return tiers
    .filter((t) => days >= t.minDays)
    .reduce<T | null>((best, t) => (best === null || t.minDays > best.minDays ? t : best), null);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const TAX_BASE_LABEL: Record<TaxBase, string> = {
  rental: "the rental",
  rental_and_service_fee: "the rental and service fee",
  rental_service_fee_and_delivery: "the rental, service fee and delivery",
};

/** Copy for the listing-rule codes from get_quote_inputs.bookingRuleError. */
const RULE_MESSAGES: Record<string, string> = {
  start_in_past: "Pick a pickup date from today on.",
  outside_window: "These dates are outside when this item is available. Try different dates.",
  closed_day: "The owner doesn't hand off on that day. Pick another pickup date.",
  notice_required: "The owner needs more notice. Pick a later pickup date.",
  too_soon: "It's too late to pick up today. Pick another date.",
};

const DELIVERY_TYPE_LABEL: Record<DeliveryType, string> = {
  drop_off: "Drop-off",
  return_pickup: "Return pickup",
  both_ways: "Both ways",
};

/**
 * Delivery for a booking: one trip for drop-off or return pickup, two for both ways. The
 * round-trip discount applies only to both ways, and only if the owner set one. A round-trip
 * listing (listing rules v2) charges its one fee for both trips.
 */
export function deliveryPrice(
  tripFeeCents: number,
  type: DeliveryType,
  roundTripDiscountBps: number | null,
  roundTrip = false,
): number {
  if (roundTrip || type !== "both_ways") return tripFeeCents;
  const twoTrips = tripFeeCents * 2;
  return twoTrips - (roundTripDiscountBps ? applyBps(twoTrips, roundTripDiscountBps) : 0);
}

function deliveryDetail(tripFee: number, type: DeliveryType, bps: number | null, roundTrip = false): string {
  if (roundTrip) return "Drop-off and pickup, one fee";
  if (type !== "both_ways") return `One trip at ${formatCents(tripFee)}`;
  const base = `2 trips at ${formatCents(tripFee)}`;
  return bps ? `${base}, ${formatBps(bps)} round-trip discount` : base;
}

export type QuoteRequestInput = {
  listingId: string;
  startDate: string;
  endDate: string;
  quantity: number;
  handoff: Handoff;
  extras?: QuoteExtras;
};

export type QuoteResult =
  { ok: true; quote: Quote } | { ok: false; status: 400 | 409; body: QuoteErrorBody };

const fail = (status: 400 | 409, body: QuoteErrorBody): QuoteResult => ({
  ok: false,
  status,
  body,
});

/**
 * Validates the request against the listing's facts, then prices it.
 * `today` (YYYY-MM-DD, UTC) is injected so tests are deterministic. A start date of "yesterday in
 * UTC" is still accepted, because it is still today in US time zones.
 */
export function computeQuote(
  inputs: QuoteInputs,
  req: QuoteRequestInput,
  today: string,
): QuoteResult {
  const { config } = inputs;

  // ---- Dates ----
  if (toUtcMs(req.endDate) < toUtcMs(req.startDate)) {
    return fail(400, {
      error: "invalid_dates",
      reason: "end_before_start",
      message: "The return date must be on or after the pickup date.",
    });
  }
  if (toUtcMs(req.startDate) < toUtcMs(addDays(today, -1))) {
    return fail(400, {
      error: "invalid_dates",
      reason: "start_in_past",
      message: "The pickup date is in the past.",
    });
  }
  const days = rentalDays(req.startDate, req.endDate);
  if (days > config.maxRentalDays) {
    return fail(400, {
      error: "invalid_dates",
      reason: "too_long",
      message: `Rentals can be at most ${plural(config.maxRentalDays, "day")}.`,
    });
  }

  // ---- Handoff ----
  const extras = req.extras ?? {};
  const deliveryType = req.handoff === "delivery" ? (extras.deliveryType ?? null) : null;
  const wantsInstallation = extras.installation === true;
  const wantsProtection = extras.protection === true;
  if (
    req.handoff === "pickup" &&
    (extras.deliveryType || extras.deliveryZip || wantsInstallation)
  ) {
    return fail(400, {
      error: "invalid_request",
      reason: "delivery_options_need_delivery",
      message: "Delivery options and installation need delivery.",
    });
  }
  const deliveryFee = inputs.tripFeeCents;
  if (req.handoff === "delivery" && (!inputs.deliveryEnabled || deliveryFee === null)) {
    return fail(400, {
      error: "delivery_unavailable",
      message: "This owner doesn't deliver. Choose pickup instead.",
    });
  }
  if (req.handoff === "delivery" && (deliveryFee ?? 0) > config.maxDeliveryFeeCents) {
    return fail(400, {
      error: "delivery_unavailable",
      reason: "trip_fee_over_max",
      message: "Delivery isn't available for this listing right now. Choose pickup instead.",
    });
  }
  const roundTrip = inputs.deliveryRoundTrip === true;
  if (req.handoff === "delivery" && roundTrip && deliveryType && deliveryType !== "both_ways") {
    return fail(400, {
      error: "delivery_unavailable",
      reason: "round_trip_only",
      message: "This owner delivers and picks the item up again. Choose delivery both ways.",
    });
  }
  if (req.handoff === "delivery" && extras.deliveryZip) {
    const check = inputs.deliveryZipCheck;
    if (!check || !check.known) {
      return fail(400, {
        error: "unknown_zip",
        message: "We don't recognise that ZIP code. Check it and try again.",
      });
    }
    if (!check.withinRadius) {
      return fail(409, {
        error: "outside_delivery_area",
        message: "This address is outside the owner's delivery area. Choose pickup instead.",
      });
    }
  }
  if (
    wantsInstallation &&
    (!inputs.installationOffered ||
      inputs.installationFeeCents === null ||
      (deliveryType !== "drop_off" && deliveryType !== "both_ways"))
  ) {
    return fail(400, {
      error: "installation_unavailable",
      message: inputs.installationOffered
        ? "Installation needs a drop-off delivery."
        : "The owner doesn't offer installation.",
    });
  }

  const protectionAvailable =
    config.protectionOffered && inputs.itemValueCents > config.damageWaiverDeductibleCents;
  if (wantsProtection && !protectionAvailable) {
    return fail(400, {
      error: "protection_unavailable",
      message: "Damage protection isn't available for this item.",
    });
  }

  // ---- Availability (server-decided; the UI only shows the result) ----
  if (inputs.blockedRanges.length > 0) {
    return fail(409, {
      error: "dates_unavailable",
      message: "Some of these dates aren't available. Try different dates.",
      blockedRanges: inputs.blockedRanges,
    });
  }
  if (inputs.bookingRuleError) {
    return fail(409, {
      error: "dates_unavailable",
      reason: inputs.bookingRuleError,
      message: RULE_MESSAGES[inputs.bookingRuleError] ?? "These dates aren't available. Try different dates.",
    });
  }
  if (inputs.unitsAvailable === 0) {
    return fail(409, {
      error: "sold_out",
      message: "Sold out for these dates.",
      unitsAvailable: 0,
    });
  }
  if (req.quantity > inputs.unitsAvailable) {
    return fail(409, {
      error: "insufficient_quantity",
      message: `Only ${plural(inputs.unitsAvailable, "unit")} available for these dates.`,
      unitsAvailable: inputs.unitsAvailable,
    });
  }

  // ---- Money ----
  const rentalCents = inputs.dailyRateCents * req.quantity * days;
  const tier = pickDiscountTier(inputs.discountTiers, days);
  const discountCents = tier ? applyBps(rentalCents, tier.percentOffBps) : 0;
  const discountedRentalCents = rentalCents - discountCents;
  const serviceFeeBpsCents = applyBps(discountedRentalCents, config.serviceFeeBps);
  const serviceFeeCents = Math.max(serviceFeeBpsCents, config.serviceFeeMinCents);
  const tripFee = deliveryFee ?? 0;
  const deliveryCents =
    req.handoff !== "delivery"
      ? 0
      : deliveryType
        ? deliveryPrice(tripFee, deliveryType, inputs.roundTripDiscountBps, roundTrip)
        : tripFee;
  const protectionOfferCents =
    config.protectionPricingMode === "item_value_bps"
      ? Math.max(applyBps(inputs.itemValueCents, config.protectionItemValueBps), config.protectionMinCents)
      : applyBps(discountedRentalCents, config.protectionRateBps);
  const protectionCents = wantsProtection ? protectionOfferCents : 0;
  const installationCents = wantsInstallation ? (inputs.installationFeeCents ?? 0) : 0;

  const taxedExtras: string[] = [];
  if (wantsProtection && config.taxIncludesProtection) taxedExtras.push("protection");
  if (wantsInstallation && config.taxIncludesInstallation) taxedExtras.push("installation");
  const taxableCents =
    discountedRentalCents +
    (config.taxBase === "rental" ? 0 : serviceFeeCents) +
    (config.taxBase === "rental_service_fee_and_delivery" ? deliveryCents : 0) +
    (wantsProtection && config.taxIncludesProtection ? protectionCents : 0) +
    (wantsInstallation && config.taxIncludesInstallation ? installationCents : 0);
  const taxCents = applyBps(taxableCents, config.taxRateBps);

  const lines: QuoteLine[] = [
    {
      kind: "rental",
      label: `Rental · ${plural(req.quantity, "unit")} · ${plural(days, "day")}`,
      detail: `${formatCents(inputs.dailyRateCents)} per unit per day`,
      amountCents: rentalCents,
      isFromPrice: false,
    },
  ];
  if (tier && discountCents > 0) {
    lines.push({
      kind: "discount",
      label: "Multi-day discount",
      detail: `${formatBps(tier.percentOffBps)} off for ${tier.minDays}+ days`,
      amountCents: -discountCents,
      isFromPrice: false,
    });
  }
  lines.push({
    kind: "service_fee",
    label: "Service fee",
    detail:
      serviceFeeCents > serviceFeeBpsCents
        ? "Minimum service fee"
        : `${formatBps(config.serviceFeeBps)} of the rental`,
    amountCents: serviceFeeCents,
    isFromPrice: false,
  });
  if (req.handoff === "delivery") {
    lines.push(
      deliveryType
        ? {
            kind: "delivery",
            label: `Delivery (${DELIVERY_TYPE_LABEL[deliveryType]})`,
            detail: deliveryDetail(tripFee, deliveryType, inputs.roundTripDiscountBps, roundTrip),
            amountCents: deliveryCents,
            isFromPrice: false,
          }
        : {
            kind: "delivery",
            label: "Delivery",
            detail: roundTrip
              ? "Drop-off and pickup, one fee; confirmed on the next page"
              : "Starting fee for one trip; confirmed on the next page",
            amountCents: deliveryCents,
            isFromPrice: true,
          },
    );
  }
  if (wantsInstallation) {
    lines.push({
      kind: "installation",
      label: "Setup & installation",
      detail: "Provided by the owner",
      amountCents: installationCents,
      isFromPrice: false,
    });
  }
  if (wantsProtection) {
    lines.push({
      kind: "protection",
      label: "Damage protection",
      detail: `${
        config.protectionPricingMode === "item_value_bps"
          ? "Based on the declared item value"
          : `${formatBps(config.protectionRateBps)} of the rental`
      } · you pay at most ${formatCents(config.damageWaiverDeductibleCents)} per claim`,
      amountCents: protectionCents,
      isFromPrice: false,
    });
  }
  const taxedExtrasLabel = taxedExtras.length ? `, plus ${taxedExtras.join(" and ")}` : "";
  lines.push({
    kind: "tax",
    label: "Estimated tax",
    detail: `${formatBps(config.taxRateBps)} on ${TAX_BASE_LABEL[config.taxBase]}${taxedExtrasLabel} (${formatCents(taxableCents)})`,
    amountCents: taxCents,
    isFromPrice: false,
  });

  const totalCents = lines.reduce((sum, l) => sum + l.amountCents, 0);
  const deliveryOffer =
    inputs.deliveryEnabled && deliveryFee !== null
      ? {
          tripFeeCents: deliveryFee,
          dropOffCents: deliveryPrice(deliveryFee, "drop_off", inputs.roundTripDiscountBps, roundTrip),
          returnPickupCents: deliveryPrice(
            deliveryFee,
            "return_pickup",
            inputs.roundTripDiscountBps,
            roundTrip,
          ),
          bothWaysCents: deliveryPrice(deliveryFee, "both_ways", inputs.roundTripDiscountBps, roundTrip),
          roundTripDiscountBps: inputs.roundTripDiscountBps,
        }
      : null;

  return {
    ok: true,
    quote: {
      listingId: inputs.listingId,
      startDate: req.startDate,
      endDate: req.endDate,
      days,
      quantity: req.quantity,
      handoff: req.handoff,
      currency: "usd",
      lines,
      total: { label: "Estimated total", amountCents: totalCents },
      hold: {
        label: "Refundable hold",
        // Per unit (hold_bps of the declared item value); the renter sees the total for their units.
        amountCents: config.holdAmountCents * req.quantity,
      },
      policy: {
        freeCancellationBy: subtractHours(req.startDate, config.cancelFullRefundHours),
        holdLeadHours: config.holdLeadHours,
      },
      unitsAvailable: inputs.unitsAvailable,
      extras: { deliveryType, installation: wantsInstallation, protection: wantsProtection },
      protection: {
        available: protectionAvailable,
        priceCents: protectionAvailable ? protectionOfferCents : 0,
        deductibleCents: config.damageWaiverDeductibleCents,
        coverageCents: config.protectionCoverageCents,
      },
      liability: {
        declaredValueCents: inputs.itemValueCents,
        withoutProtectionMaxCents: inputs.itemValueCents,
        withProtectionMaxCents: protectionAvailable
          ? Math.min(inputs.itemValueCents, config.damageWaiverDeductibleCents)
          : null,
      },
      offers: {
        protection: protectionAvailable
          ? { amountCents: protectionOfferCents, coverageCents: config.protectionCoverageCents }
          : null,
        installation:
          inputs.installationOffered && inputs.installationFeeCents !== null
            ? { amountCents: inputs.installationFeeCents }
            : null,
        delivery: deliveryOffer,
      },
      holdMinutes: config.bookingHoldMinutes,
    },
  };
}

/** Amount per line kind (0 when absent); discounts come back positive. */
export function quoteAmounts(quote: Quote) {
  const by = (kind: QuoteLine["kind"]) =>
    quote.lines.filter((l) => l.kind === kind).reduce((s, l) => s + l.amountCents, 0);
  return {
    rentalCents: by("rental"),
    discountCents: Math.abs(by("discount")),
    serviceFeeCents: by("service_fee"),
    deliveryCents: by("delivery"),
    installationCents: by("installation"),
    protectionCents: by("protection"),
    taxCents: by("tax"),
    totalCents: quote.total.amountCents,
    holdCents: quote.hold.amountCents,
  };
}
