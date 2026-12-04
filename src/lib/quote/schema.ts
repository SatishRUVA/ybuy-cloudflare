import { z } from "zod";

/** ISO calendar date (YYYY-MM-DD) that is also a real date (rejects 2027-02-30). */
export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, "Not a real date");

export const HandoffSchema = z.enum(["pickup", "delivery"]);
export type Handoff = z.infer<typeof HandoffSchema>;

export const DeliveryTypeSchema = z.enum(["drop_off", "return_pickup", "both_ways"]);
export type DeliveryType = z.infer<typeof DeliveryTypeSchema>;

export const ZipCode = z.string().regex(/^\d{5}$/, "Use a 5-digit ZIP code");

/**
 * Booking extras (review page). Omitted on the listing card, where delivery is a "from" price.
 * With `deliveryType` set, delivery is priced firmly; `deliveryZip` adds the radius check.
 */
export const QuoteExtrasSchema = z.strictObject({
  deliveryType: DeliveryTypeSchema.optional(),
  deliveryZip: ZipCode.optional(),
  installation: z.boolean().optional(),
  protection: z.boolean().optional(),
});
export type QuoteExtras = z.infer<typeof QuoteExtrasSchema>;

export const QuoteRequestSchema = z.strictObject({
  listingId: z.uuid(),
  startDate: IsoDate,
  endDate: IsoDate,
  quantity: z.number().int().min(1).max(999),
  handoff: HandoffSchema,
  extras: QuoteExtrasSchema.optional(),
});
export type QuoteRequest = z.infer<typeof QuoteRequestSchema>;

export const TaxBaseSchema = z.enum([
  "rental",
  "rental_and_service_fee",
  "rental_service_fee_and_delivery",
]);
export type TaxBase = z.infer<typeof TaxBaseSchema>;

export const DateRangeSchema = z.object({ startsOn: IsoDate, endsOn: IsoDate });
export type DateRange = z.infer<typeof DateRangeSchema>;

export const DiscountTierSchema = z.object({
  minDays: z.number().int().min(2),
  percentOffBps: z.number().int().min(1).max(10_000),
});
export type DiscountTier = z.infer<typeof DiscountTierSchema>;

/** Output of the `get_quote_inputs` RPC: facts only, no computed money. */
export const QuoteInputsSchema = z.object({
  listingId: z.uuid(),
  dailyRateCents: z.number().int().positive(),
  totalUnits: z.number().int().nonnegative(),
  unitsAvailable: z.number().int().nonnegative(),
  /** The owner's declared item value per unit (caps damage liability; hold = hold_bps of this). */
  itemValueCents: z.number().int().nonnegative(),
  discountTiers: z.array(DiscountTierSchema),
  deliveryEnabled: z.boolean(),
  tripFeeCents: z.number().int().nonnegative().nullable(),
  /** Off the two trips of a both-ways delivery; null when the owner set none. */
  roundTripDiscountBps: z.number().int().min(1).max(10_000).nullable(),
  /** Phase 12a: `tripFeeCents` is one fee for both trips; only both-ways delivery is offered. */
  deliveryRoundTrip: z.boolean().optional(),
  /** Phase 12a: listing-rule result for the dates (window, weekday, notice, same-day lead); null = ok. */
  bookingRuleError: z.string().nullable().optional(),
  installationOffered: z.boolean(),
  installationFeeCents: z.number().int().nonnegative().nullable(),
  /** Present when the request carried a delivery ZIP. */
  deliveryZipCheck: z
    .object({ zip: z.string(), known: z.boolean(), withinRadius: z.boolean() })
    .nullable(),
  blockedRanges: z.array(DateRangeSchema),
  config: z.object({
    serviceFeeBps: z.number().int().nonnegative(),
    serviceFeeMinCents: z.number().int().nonnegative(),
    taxRateBps: z.number().int().nonnegative(),
    taxBase: TaxBaseSchema,
    taxIncludesProtection: z.boolean(),
    taxIncludesInstallation: z.boolean(),
    /** Hold for one unit; the quote multiplies it by the units booked. */
    holdAmountCents: z.number().int().nonnegative(),
    maxRentalDays: z.number().int().positive(),
    maxDeliveryFeeCents: z.number().int().nonnegative(),
    protectionRateBps: z.number().int().nonnegative(),
    protectionCoverageCents: z.number().int().nonnegative(),
    protectionOffered: z.boolean(),
    protectionPricingMode: z.enum(["rental_bps", "item_value_bps"]),
    protectionItemValueBps: z.number().int().nonnegative(),
    protectionMinCents: z.number().int().nonnegative(),
    damageWaiverDeductibleCents: z.number().int().nonnegative(),
    bookingHoldMinutes: z.number().int().positive(),
    /** Hours before pickup when cancellation becomes fully refundable. */
    cancelFullRefundHours: z.number().int().nonnegative(),
    /** Hours before pickup when the security hold is placed. */
    holdLeadHours: z.number().int().positive(),
  }),
});
export type QuoteInputs = z.infer<typeof QuoteInputsSchema>;

export const QuoteLineKindSchema = z.enum([
  "rental",
  "discount",
  "service_fee",
  "delivery",
  "installation",
  "protection",
  "tax",
]);
export type QuoteLineKind = z.infer<typeof QuoteLineKindSchema>;

export const QuoteLineSchema = z.object({
  kind: QuoteLineKindSchema,
  label: z.string(),
  detail: z.string().nullable(),
  /** Negative for discounts. */
  amountCents: z.number().int(),
  /** Starting price ("from $15.00"); the final figure is confirmed at checkout. */
  isFromPrice: z.boolean(),
});
export type QuoteLine = z.infer<typeof QuoteLineSchema>;

export const QuoteSchema = z.object({
  listingId: z.uuid(),
  startDate: IsoDate,
  endDate: IsoDate,
  days: z.number().int().positive(),
  quantity: z.number().int().positive(),
  handoff: HandoffSchema,
  currency: z.literal("usd"),
  lines: z.array(QuoteLineSchema),
  total: z.object({ label: z.string(), amountCents: z.number().int().nonnegative() }),
  /** Refundable hold. Shown separately and never part of `total`. */
  hold: z.object({ label: z.string(), amountCents: z.number().int().nonnegative() }),
  /** Plain-language reassurance facts, computed here from platform_config (never in the UI). */
  policy: z.object({
    /** Last day a cancellation is fully refundable, as YYYY-MM-DD. */
    freeCancellationBy: IsoDate,
    /** Hours before pickup that the hold is placed. */
    holdLeadHours: z.number().int().positive(),
  }),
  unitsAvailable: z.number().int().nonnegative(),
  /** Extras as priced (echo of the request, after validation). */
  extras: z.object({
    deliveryType: DeliveryTypeSchema.nullable(),
    installation: z.boolean(),
    protection: z.boolean(),
  }),
  /** Damage protection as offered for this listing (hidden when `available` is false). */
  protection: z.object({
    available: z.boolean(),
    priceCents: z.number().int().nonnegative(),
    deductibleCents: z.number().int().nonnegative(),
    coverageCents: z.number().int().nonnegative(),
  }),
  /** Most the renter could owe for damage: the declared value is a ceiling, not an amount. */
  liability: z.object({
    declaredValueCents: z.number().int().nonnegative(),
    withoutProtectionMaxCents: z.number().int().nonnegative(),
    withProtectionMaxCents: z.number().int().nonnegative().nullable(),
  }),
  /** Server-formatted offers for the review page toggles (null when not offered). */
  offers: z.object({
    protection: z.object({ amountCents: z.number().int(), coverageCents: z.number().int() }).nullable(),
    installation: z.object({ amountCents: z.number().int() }).nullable(),
    delivery: z
      .object({
        tripFeeCents: z.number().int(),
        dropOffCents: z.number().int(),
        returnPickupCents: z.number().int(),
        bothWaysCents: z.number().int(),
        roundTripDiscountBps: z.number().int().nullable(),
      })
      .nullable(),
  }),
  holdMinutes: z.number().int().positive(),
});
export type Quote = z.infer<typeof QuoteSchema>;

export const QuoteErrorCodeSchema = z.enum([
  "invalid_request",
  "invalid_dates",
  "delivery_unavailable",
  "unknown_zip",
  "outside_delivery_area",
  "installation_unavailable",
  "protection_unavailable",
  "listing_not_found",
  "dates_unavailable",
  "sold_out",
  "insufficient_quantity",
  "quote_unavailable",
  "quote_failed",
]);
export type QuoteErrorCode = z.infer<typeof QuoteErrorCodeSchema>;

export const QuoteErrorSchema = z.object({
  error: QuoteErrorCodeSchema,
  message: z.string(),
  reason: z.string().optional(),
  unitsAvailable: z.number().int().nonnegative().optional(),
  blockedRanges: z.array(DateRangeSchema).optional(),
});
export type QuoteErrorBody = z.infer<typeof QuoteErrorSchema>;
