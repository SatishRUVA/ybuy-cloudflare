import { z } from "zod";

/** Shapes returned by the Phase 7 dashboard functions (supabase/migrations/…_dashboards.sql). */
export const RENTER_TABS = ["upcoming", "active", "past", "saved", "bids"] as const;
export type RenterTab = (typeof RENTER_TABS)[number];
export const OWNER_SECTIONS = ["listings", "bookings", "auctions"] as const;
export type OwnerSection = (typeof OWNER_SECTIONS)[number];

export const PAGE_SIZE = 10;

const Window = z.object({
  leg: z.enum(["drop_off", "return_pickup"]),
  date: z.string(),
  start: z.string(),
  end: z.string(),
  /** Listing zone; start/end are wall-clock times in it. */
  timezone: z.string().nullable().optional(),
});
export type HandoffWindow = z.infer<typeof Window>;

const BookingStatus = z.enum([
  "pending_payment",
  "requested",
  "confirmed",
  "ready",
  "in_progress",
  "return_due",
  "overdue",
  "owner_review",
  "completed",
  "no_show",
  "unresolved",
  "cancelled",
  "declined",
  "expired",
]);
export type DashboardBookingStatus = z.infer<typeof BookingStatus>;
const NextAction = z.enum([
  "continue_payment",
  "choose_windows",
  "prepare_handoff",
  "return_item",
  "return_overdue",
  "resolve_handoff",
  "none",
]);
export type NextAction = z.infer<typeof NextAction>;

/** Phase 9d: money labels from public.dashboard_money_flags (server decides, UI labels only). */
export const MoneyFlag = z.enum(["damage_claim", "late_fee", "charge_needs_action", "unpaid_charge"]);
export type MoneyFlag = z.infer<typeof MoneyFlag>;
const MoneyFlags = z.array(z.string()).default([]).transform((xs) => xs.filter((x): x is MoneyFlag => MoneyFlag.safeParse(x).success));

const paged = <T extends z.ZodType>(item: T) =>
  z.object({ total: z.number().int().nonnegative(), items: z.array(item) });

export const RenterBookingSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable().optional(),
  cardLast4: z.string().nullable().optional(),
  listingId: z.uuid(),
  listingTitle: z.string(),
  photoPath: z.string().nullable(),
  status: BookingStatus,
  startDate: z.string(),
  endDate: z.string(),
  quantity: z.number().int(),
  handoff: z.enum(["pickup", "delivery"]),
  windows: z.array(Window),
  totalCents: z.number().int(),
  expiresAt: z.string().nullable(),
  paymentStatus: z.string(),
  isAuction: z.boolean(),
  nextAction: NextAction,
  needsWindows: z.boolean().default(false),
  moneyFlags: MoneyFlags,
});
export type RenterBooking = z.infer<typeof RenterBookingSchema>;
export const RenterBookingsSchema = paged(RenterBookingSchema);

export const RenterBidSchema = z.object({
  auctionId: z.uuid(),
  listingId: z.uuid(),
  listingTitle: z.string(),
  photoPath: z.string().nullable(),
  state: z.enum(["leading", "outbid", "won", "lost"]),
  paymentDue: z.boolean(),
  offerExpiresAt: z.string().nullable(),
  myBestCents: z.number().int().nullable(),
  highestCents: z.number().int().nullable(),
  endsAt: z.string(),
});
export type RenterBid = z.infer<typeof RenterBidSchema>;
export const RenterBidsSchema = paged(RenterBidSchema);

export const SavedItemSchema = z.object({
  listingId: z.uuid(),
  title: z.string(),
  area: z.string().nullable(),
  photoPath: z.string().nullable(),
  dailyRateCents: z.number().int().nullable(),
  savedAt: z.string(),
});
export type SavedItem = z.infer<typeof SavedItemSchema>;
export const SavedItemsSchema = paged(SavedItemSchema);

export const RenterCountsSchema = z.object({
  upcoming: z.number().int(),
  active: z.number().int(),
  past: z.number().int(),
  saved: z.number().int(),
  bids: z.number().int(),
  /** Bookings still waiting for the renter to choose pickup and return windows. */
  needsWindows: z.number().int().default(0),
});
export type RenterCounts = z.infer<typeof RenterCountsSchema>;

const Address = z.object({
  street: z.string(),
  unit: z.string().nullable().optional(),
  city: z.string().nullable(),
  region: z.string().nullable(),
  postalCode: z.string(),
});

export const BookingDetailSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable().optional(),
  termsVersion: z.string().nullable().optional(),
  cardLast4: z.string().nullable().optional(),
  listingId: z.uuid(),
  listingTitle: z.string(),
  photoPath: z.string().nullable(),
  ownerName: z.string(),
  status: BookingStatus,
  paymentStatus: z.string(),
  expiresAt: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  startDate: z.string(),
  endDate: z.string(),
  quantity: z.number().int(),
  handoff: z.enum(["pickup", "delivery"]),
  windows: z.array(Window),
  isAuction: z.boolean(),
  nextAction: NextAction,
  needsWindows: z.boolean().default(false),
  moneyFlags: MoneyFlags,
  breakdown: z.object({
    rentalCents: z.number().int(),
    discountCents: z.number().int(),
    serviceFeeCents: z.number().int(),
    deliveryCents: z.number().int(),
    installationCents: z.number().int(),
    protectionCents: z.number().int(),
    taxCents: z.number().int(),
    totalCents: z.number().int(),
  }),
  holdCents: z.number().int(),
  extras: z.object({
    protection: z.boolean(),
    installation: z.boolean(),
    deliveryType: z.enum(["drop_off", "return_pickup", "both_ways"]).nullable(),
  }),
  pickup: z
    .object({
      area: z.string().nullable(),
      addressVisible: z.boolean(),
      address: Address.nullable(),
    })
    .nullable(),
  deliveryAddress: z
    .object({
      street: z.string(),
      unit: z.string().nullable().optional(),
      postalCode: z.string(),
    })
    .nullable(),
});
export type BookingDetail = z.infer<typeof BookingDetailSchema>;

const ListingStatus = z.enum(["draft", "pending_review", "published", "paused", "closed", "archived"]);
export type DashboardListingStatus = z.infer<typeof ListingStatus>;

export const OwnerSummarySchema = z.object({
  upcomingBookings: z.number().int(),
  listingsByStatus: z.object({
    draft: z.number().int(),
    pending_review: z.number().int(),
    published: z.number().int(),
    paused: z.number().int(),
    archived: z.number().int(),
    closed: z.number().int().default(0),
  }),
  auctionsRunning: z.number().int(),
  pendingEarningsCents: z.number().int(),
  /** Server copy under the earnings tile (Phase 9b). */
  earningsNote: z.string().optional(),
});
export type OwnerSummary = z.infer<typeof OwnerSummarySchema>;

export const OwnerListingSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable().optional(),
  title: z.string(),
  status: ListingStatus,
  photoPath: z.string().nullable(),
  pausedReason: z.string().nullable(),
  reviewNote: z.string().nullable(),
  biddingEnabled: z.boolean(),
  updatedAt: z.string(),
});
export type OwnerListing = z.infer<typeof OwnerListingSchema>;
export const OwnerListingsSchema = paged(OwnerListingSchema);

export const OwnerBookingSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable().optional(),
  listingId: z.uuid(),
  listingTitle: z.string(),
  renterName: z.string(),
  status: BookingStatus,
  startDate: z.string(),
  endDate: z.string(),
  quantity: z.number().int(),
  handoff: z.enum(["pickup", "delivery"]),
  windows: z.array(Window),
  needsWindows: z.boolean().default(false),
  moneyFlags: MoneyFlags,
});
export type OwnerBooking = z.infer<typeof OwnerBookingSchema>;
export const OwnerBookingsSchema = paged(OwnerBookingSchema);

export const OwnerAuctionSchema = z.object({
  auctionId: z.uuid(),
  publicCode: z.string().nullable().optional(),
  listingId: z.uuid(),
  listingTitle: z.string(),
  phase: z.enum(["scheduled", "live", "ended", "offered", "sold", "unsold", "cancelled"]),
  startingPriceCents: z.number().int(),
  currentBidCents: z.number().int().nullable(),
  bidCount: z.number().int(),
  startsAt: z.string(),
  endsAt: z.string(),
});
export type OwnerAuction = z.infer<typeof OwnerAuctionSchema>;
export const OwnerAuctionsSchema = paged(OwnerAuctionSchema);

export const OwnerBookingRequestSchema = z.object({
  bookingId: z.uuid(),
  listingId: z.uuid(),
  listingTitle: z.string(),
  photoPath: z.string().nullable(),
  renterFirstName: z.string(),
  renterRatingAverage: z.number().nullable(),
  renterRatingCount: z.number().int().nonnegative(),
  startDate: z.string(),
  endDate: z.string(),
  quantity: z.number().int().positive(),
  totalCents: z.number().int().nonnegative(),
  replyBy: z.string(),
});
export type OwnerBookingRequest = z.infer<typeof OwnerBookingRequestSchema>;
export const OwnerBookingRequestsSchema = z.object({
  serverNow: z.string(),
  items: z.array(OwnerBookingRequestSchema),
});
export type OwnerBookingRequests = z.infer<typeof OwnerBookingRequestsSchema>;

export const BadgesSchema = z.object({ renting: z.number().int(), owning: z.number().int() });
export type Badges = z.infer<typeof BadgesSchema>;
