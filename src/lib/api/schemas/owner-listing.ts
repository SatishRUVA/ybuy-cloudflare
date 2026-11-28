import { z } from "zod";

/**
 * Owner listing wizard contract, shared by the route handlers and the browser. These schemas only
 * check shape; limits (fees, radius, durations, tiers…) are enforced by the database RPCs from
 * platform_config and surface as the error codes below.
 */
export const WIZARD_STEPS = [
  "photos",
  "basics",
  "pricing",
  "availability",
  "handoff",
  "bidding",
  "review",
] as const;
export type WizardStepId = (typeof WIZARD_STEPS)[number];
export const SAVE_STEPS = [
  "photos",
  "basics",
  "pricing",
  "availability",
  "handoff",
  "bidding",
] as const;
export type SaveStepId = (typeof SAVE_STEPS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a valid date.");
const cents = z.number().int().min(0).max(100_000_000);
const token = z.string().min(1).nullish();
const clock = z.string().regex(/^\d{2}:\d{2}$/);

export const BasicsInputSchema = z.object({
  title: z.string().max(200),
  description: z.string().max(10_000),
  categoryId: z.uuid().nullable(),
  itemValueCents: cents,
  expectedUpdatedAt: token,
});
export const PhotosInputSchema = z.object({
  paths: z.array(z.string().min(1).max(300)).max(50),
  expectedUpdatedAt: token,
});
export const PricingInputSchema = z.object({
  dailyRateCents: cents,
  quantity: z.number().int().min(0).max(100_000),
  tiers: z.array(
    z.object({
      minDays: z.number().int().min(0).max(1000),
      percentOffBps: z.number().int().min(0).max(100_000),
    }),
  ),
  expectedUpdatedAt: token,
});
export const AvailabilityInputSchema = z.object({
  ranges: z.array(z.object({ startsOn: isoDate, endsOn: isoDate })).max(500),
  expectedUpdatedAt: token,
});
export const HandoffInputSchema = z.object({
  area: z.string().max(200),
  pickupArea: z.string().max(300),
  zip: z.string().max(10),
  street: z.string().max(200).optional(),
  unit: z.string().max(40).optional(),
  city: z.string().max(60).optional(),
  state: z.string().max(2).optional(),
  placeId: z.string().max(300).optional(),
  deliveryEnabled: z.boolean(),
  tripFeeCents: cents.nullable(),
  roundTripDiscountBps: z.number().int().min(0).max(100_000).nullable(),
  radiusMiles: z.number().min(0).max(1000).nullable(),
  days: z.array(z.number().int().min(0).max(6)).max(7).nullable(),
  start: clock.nullable(),
  end: clock.nullable(),
  capacity: z.number().int().min(0).max(1000).nullable(),
  installationOffered: z.boolean(),
  installationFeeCents: cents.nullable(),
  expectedUpdatedAt: token,
});
export const BiddingInputSchema = z.object({
  enabled: z.boolean(),
  startDate: isoDate.nullable(),
  endDate: isoDate.nullable(),
  quantity: z.number().int().min(0).max(100_000).nullable(),
  startingPriceCents: cents.nullable(),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
  pickupCutoff: z.string().nullable(),
  expectedUpdatedAt: token,
});

export const StepInputSchemas = {
  basics: BasicsInputSchema,
  photos: PhotosInputSchema,
  pricing: PricingInputSchema,
  availability: AvailabilityInputSchema,
  handoff: HandoffInputSchema,
  bidding: BiddingInputSchema,
} as const;
export type BasicsInput = z.infer<typeof BasicsInputSchema>;
export type PhotosInput = z.infer<typeof PhotosInputSchema>;
export type PricingInput = z.infer<typeof PricingInputSchema>;
export type AvailabilityInput = z.infer<typeof AvailabilityInputSchema>;
export type HandoffInput = z.infer<typeof HandoffInputSchema>;
export type BiddingInput = z.infer<typeof BiddingInputSchema>;

/** Messages for the error codes the 6a RPCs raise (raise_code). Limits come back in `detail`. */
export const ERROR_MESSAGES: Record<string, string> = {
  invalid_title: "Use a title between 3 and 100 characters.",
  invalid_description: "Keep the description under 4,000 characters.",
  invalid_category: "Choose a category.",
  invalid_value: "Enter an item value of at least $1.",
  value_too_high: "This item's value is above what we can list right now.",
  locked_item_value: "The item value can't change while it has upcoming bookings.",
  too_many_photos: "You've added more photos than allowed.",
  photos_required: "Add at least the minimum number of photos.",
  invalid_photo_path: "One of the photos is invalid. Remove it and add it again.",
  photo_missing: "A photo didn't finish uploading. Add it again.",
  invalid_rate: "Enter a daily rate above $0.",
  invalid_price: "Enter a price above $0.",
  invalid_quantity: "Enter a quantity of at least 1.",
  locked_quantity: "You can't go below the units that are already booked.",
  too_many_tiers: "You've added more discounts than allowed.",
  invalid_discount: "Enter a discount between 1% and the maximum.",
  invalid_discount_days: "Discount days must be 2 or more, and each one different.",
  discount_not_rising: "Longer rentals need a bigger discount.",
  discount_over_max: "That discount is above the maximum.",
  too_many_ranges: "You've blocked more date ranges than allowed.",
  invalid_range: "Each blocked range must end on or after it starts.",
  range_in_past: "Blocked dates can't be in the past.",
  locked_dates: "Some of those dates are already booked or in an auction.",
  invalid_area: "Enter your neighborhood (2–80 characters).",
  invalid_pickup_area: "Describe the pickup area (2–120 characters).",
  unknown_zip: "We don't recognize that ZIP code.",
  invalid_address: "Enter the street address, city and state of your pickup spot.",
  invalid_fee: "Enter a fee of $0 or more.",
  fee_over_max: "That delivery fee is above the maximum.",
  radius_over_max: "That delivery radius is above the maximum.",
  invalid_delivery_days: "Choose at least one delivery day.",
  invalid_delivery_hours: "Delivery hours must fit at least one delivery window.",
  capacity_over_max: "That slot capacity is above the maximum.",
  installation_requires_delivery: "Installation needs delivery turned on.",
  installation_fee_over_max: "That installation fee is above the maximum.",
  locked_delivery: "Delivery can't be turned off while bookings use it.",
  locked_installation: "Installation can't be turned off while bookings use it.",
  pickup_only: "Listings with live bidding are pickup only.",
  pricing_required: "Set your pricing before enabling bidding.",
  insufficient_quantity: "Auction quantity can't exceed the units you have.",
  invalid_dates: "Choose a valid rental range that isn't in the past.",
  invalid_duration: "The auction length is outside the allowed range.",
  cutoff_too_close: "The pickup cutoff must be later after the auction ends.",
  dates_unavailable: "Those dates are blocked or already booked.",
  locked_auction: "This auction has bids and can't be changed.",
  connect_required: "Finish payout setup before publishing.",
  incomplete: "Some steps still need details.",
  listing_paused: "This listing is paused.",
  listing_archived: "This listing is archived.",
  listing_not_found: "We couldn't find that listing.",
  not_draft: "This listing is already live.",
  not_published: "Only live listings can be paused.",
  has_upcoming_bookings: "You can't archive this listing while it has upcoming bookings.",
  auction_open: "You can't archive this listing while an auction is open or has an unpaid winner.",
  stale: "This listing changed in another tab. Reload to see the latest.",
  unauthorized: "Sign in to continue.",
};

export function errorMessage(code: string | undefined): string {
  return (code && ERROR_MESSAGES[code]) || "We couldn't save that. Try again.";
}

export const StepErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  detail: z.record(z.string(), z.unknown()).optional(),
});
export type StepError = z.infer<typeof StepErrorSchema>;

export const TierOutcomeSchema = z.enum(["publish", "review", "reject"]);
export type TierOutcome = z.infer<typeof TierOutcomeSchema>;

export const ListingLocksSchema = z.object({
  upcomingBookings: z.number().int(),
  minQuantity: z.number().int(),
  quantityLocked: z.boolean(),
  itemValueLocked: z.boolean(),
  deliveryLocked: z.boolean(),
  installationLocked: z.boolean(),
  auctionLocked: z.boolean(),
  lockedRanges: z.array(z.object({ startsOn: z.string(), endsOn: z.string() })),
  archiveBlockedBy: z.string().nullish(),
});
export type ListingLocks = z.infer<typeof ListingLocksSchema>;

export const PublishResultSchema = z.object({
  status: z.enum(["published", "pending_review", "draft", "paused"]),
  outcome: TierOutcomeSchema.optional(),
  tierLabel: z.string().optional(),
});
export type PublishResult = z.infer<typeof PublishResultSchema>;

/** What the wizard renders. Prices are cents, dates ISO. */
export type WizardData = {
  id: string;
  status: "draft" | "pending_review" | "published" | "paused" | "archived";
  wizardStep: number;
  updatedAt: string;
  reviewNote: string | null;
  biddingEnabled: boolean;
  title: string;
  description: string;
  categoryId: string | null;
  itemValueCents: number;
  photos: { path: string; url: string | null }[];
  pricing: {
    dailyRateCents: number;
    quantity: number;
    tiers: { minDays: number; percentOffBps: number }[];
  } | null;
  blocked: { startsOn: string; endsOn: string }[];
  handoff: {
    area: string;
    pickupArea: string;
    zip: string;
    street: string;
    unit: string;
    city: string;
    state: string;
    placeId: string;
    deliveryEnabled: boolean;
    tripFeeCents: number | null;
    roundTripDiscountBps: number | null;
    radiusMiles: number | null;
    days: number[];
    start: string | null;
    end: string | null;
    capacity: number | null;
    installationOffered: boolean;
    installationFeeCents: number | null;
  } | null;
  auction: {
    startDate: string;
    endDate: string;
    quantity: number;
    startingPriceCents: number;
    startsAt: string | null;
    endsAt: string;
    pickupCutoff: string;
  } | null;
  locks: ListingLocks;
};

/** Business limits the forms read (platform_config, categories, value tiers, payout account). */
export type WizardConfig = {
  ownerId: string;
  photos: {
    min: number;
    max: number;
    maxBytes: number;
    minEdgePx: number;
    acceptedTypes: string[];
  };
  maxRentalDays: number;
  maxDiscountTiers: number;
  maxDiscountBps: number;
  maxBlockedRanges: number;
  maxDeliveryFeeCents: number;
  defaultRadiusMiles: number;
  maxRadiusMiles: number;
  slotMinutes: number;
  defaultSlotCapacity: number;
  maxSlotCapacity: number;
  maxInstallationFeeCents: number;
  auctionMinMinutes: number;
  auctionMaxMinutes: number;
  auctionCutoffGapMinutes: number;
  categories: { id: string; name: string }[];
  valueTiers: {
    label: string;
    minValueCents: number;
    maxValueCents: number | null;
    outcome: TierOutcome;
  }[];
  /** Starting-bid bounds as basis points of the daily rate; null when that bound is switched off. */
  auctionBounds: { floorBps: number | null; capBps: number | null };
  payouts: { detailsSubmitted: boolean; payoutsEnabled: boolean };
};
