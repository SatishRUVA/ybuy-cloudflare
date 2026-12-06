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
  "review",
] as const;
export type WizardStepId = (typeof WIZARD_STEPS)[number];
export const SAVE_STEPS = [
  "photos",
  "basics",
  "pricing",
  "availability",
  "handoff",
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
  weeklyDiscountBps: z.number().int().min(0).max(100_000),
  monthlyDiscountBps: z.number().int().min(0).max(100_000),
  bookingMode: z.enum(["instant", "request"]).default("instant"),
  expectedUpdatedAt: token,
});
export const AvailabilityInputSchema = z.object({
  ranges: z.array(z.object({ startsOn: isoDate, endsOn: isoDate })).max(500),
  opensOn: isoDate,
  closesOn: isoDate,
  noticeDays: z.number().int().min(0).max(30),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  expectedUpdatedAt: token,
});
const pickupHours = z.object({
  weekday: z.number().int().min(0).max(6),
  open: clock,
  close: clock,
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
  /** Handoff times: preset ids from config, or custom ranges (one per open weekday). */
  presets: z.array(z.string().min(1).max(40)).max(10).nullable(),
  customHours: z.array(pickupHours).max(42).nullable(),
  timezone: z.string().min(1).max(64).nullable(),
  capacity: z.number().int().min(1).max(1000),
  turnaroundDays: z.number().int().min(0).max(30),
  deliveryEnabled: z.boolean(),
  deliveryFeeCents: cents.nullable(),
  radiusMiles: z.number().min(0).max(1000).nullable(),
  installationOffered: z.boolean(),
  installationFeeCents: cents.nullable(),
  expectedUpdatedAt: token,
});

export const StepInputSchemas = {
  basics: BasicsInputSchema,
  photos: PhotosInputSchema,
  pricing: PricingInputSchema,
  availability: AvailabilityInputSchema,
  handoff: HandoffInputSchema,
} as const;
export type BasicsInput = z.infer<typeof BasicsInputSchema>;
export type PhotosInput = z.infer<typeof PhotosInputSchema>;
export type PricingInput = z.infer<typeof PricingInputSchema>;
export type AvailabilityInput = z.infer<typeof AvailabilityInputSchema>;
export type HandoffInput = z.infer<typeof HandoffInputSchema>;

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
  invalid_discount: "Enter a discount of 0% or more.",
  discount_over_max: "That discount is above the maximum.",
  monthly_below_weekly: "Make the monthly discount at least the weekly one.",
  invalid_open_date: "Choose an opening date that isn't in the past or too far ahead.",
  invalid_window: "Check your dates: a listing can only stay open for a limited number of days.",
  invalid_notice: "Choose one of the notice options.",
  invalid_weekdays: "Choose at least one day of the week.",
  invalid_preset: "Choose at least one time of day.",
  invalid_hours: "Handoff hours need to be at least an hour long and not overlap.",
  invalid_timezone: "We couldn't read your time zone. Try again.",
  invalid_turnaround: "That time between rentals isn't allowed.",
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
  locked_auction: "This auction has bids and can't be changed.",
  invalid_booking_mode: "Choose how renters book this listing.",
  listing_closed: "This listing has closed. Reopen it from your dashboard.",
  not_closed: "Only closed listings can be reopened.",
  window_too_short: "Bidding needs dates at least 2 days away, and this listing closes before then.",
  too_soon: "Bidding needs a first day at least 2 days away so renters have time to bid.",
  invalid_dates: "Check the bid dates: the return day must be after the first day.",
  min_bid_out_of_range: "Choose a lowest bid between the lowest allowed and the Book now price.",
  insufficient_quantity: "Choose how many units to open for bids.",
  closed_window: "Those dates fall outside your listing window.",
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
  /** Whether the owner can be paid out yet; publishing never depends on it. */
  payoutsReady: z.boolean().optional(),
});
export type PublishResult = z.infer<typeof PublishResultSchema>;

export const BiddingInputSchema = z.object({
  enabled: z.boolean(),
  startDate: isoDate.nullish(),
  endDate: isoDate.nullish(),
  quantity: z.number().int().min(1).max(100_000).nullish(),
  minBidCents: z.number().int().min(1).max(100_000_000).nullish(),
  expectedUpdatedAt: token,
});
export type BiddingInput = z.infer<typeof BiddingInputSchema>;

/** What the wizard renders. Prices are cents, dates ISO. */
export type WizardData = {
  id: string;
  status: "draft" | "pending_review" | "published" | "paused" | "closed" | "archived";
  wizardStep: number;
  updatedAt: string;
  reviewNote: string | null;
  title: string;
  description: string;
  categoryId: string | null;
  itemValueCents: number;
  bookingMode: "instant" | "request";
  photos: { path: string; url: string | null }[];
  pricing: {
    dailyRateCents: number;
    quantity: number;
    weeklyDiscountBps: number;
    monthlyDiscountBps: number;
  } | null;
  /** Null until the owner has saved the availability step. */
  window: { opensOn: string; closesOn: string; noticeDays: number; weekdays: number[] } | null;
  blocked: { startsOn: string; endsOn: string }[];
  timezone: string | null;
  pickupHours: { weekday: number; open: string; close: string; capacity: number }[];
  turnaroundDays: number;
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
    deliveryFeeCents: number | null;
    radiusMiles: number | null;
    capacity: number | null;
    installationOffered: boolean;
    installationFeeCents: number | null;
  } | null;
  locks: ListingLocks;
};

export type HandoffPreset = { id: string; label: string; open: string; close: string };

/** Business limits the forms read (get_app_config.listing, categories, payout account). */
export type WizardConfig = {
  ownerId: string;
  photos: {
    min: number;
    max: number;
    maxBytes: number;
    minEdgePx: number;
    acceptedTypes: string[];
  };
  pricing: {
    maxRentalDays: number;
    weeklyMinDays: number;
    monthlyMinDays: number;
    maxDiscountBps: number;
    suggestedRateBps: number;
    suggestedRateMinCents: number;
    bookingRequestHours: number;
  };
  window: {
    maxAdvanceDays: number;
    maxOpenDays: number;
    noticeOptions: number[];
    sameDayMinLeadMinutes: number;
    closeReminderDays: number;
    maxBlockedRanges: number;
  };
  handoff: {
    presets: HandoffPreset[];
    pickupSlotMinutes: number;
    deliverySlotMinutes: number;
    defaultSlotCapacity: number;
    maxSlotCapacity: number;
    maxTurnaroundDays: number;
    maxDeliveryFeeCents: number;
    defaultRadiusMiles: number;
    maxRadiusMiles: number;
    maxInstallationFeeCents: number;
  };
  bidding: {
    minStartDays: number;
    floorBps: number;
    capBps: number;
    incrementCents: number;
    closeBeforePickupHours: number;
    antiSnipeWindowSeconds: number;
    antiSnipeExtensionSeconds: number;
    antiSnipeMaxSeconds: number;
    paymentMinutes: number;
  };
  categories: { id: string; name: string }[];
  payouts: { detailsSubmitted: boolean; payoutsEnabled: boolean };
};
