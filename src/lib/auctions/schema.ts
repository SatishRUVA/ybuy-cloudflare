import { UNPAID_BALANCE_MESSAGE } from "@/lib/payments/pay-now";
import { z } from "zod";
import { CreateBookingRequestSchema } from "@/lib/booking/schema";
import { IsoDate } from "@/lib/quote/schema";

/** public.get_auction_state / place_bid. Every number is decided by the database. */
export const AuctionStateSchema = z.object({
  id: z.uuid(),
  listingId: z.uuid(),
  listingTitle: z.string().nullable(),
  status: z.enum(["open", "offered", "sold", "unsold", "cancelled"]),
  phase: z.enum(["scheduled", "live", "ended", "offered", "sold", "unsold", "cancelled"]),
  startDate: IsoDate,
  endDate: IsoDate,
  quantity: z.number().int(),
  startingPriceCents: z.number().int(),
  startsAt: z.string(),
  endsAt: z.string(),
  originalEndsAt: z.string(),
  latestEndsAt: z.string(),
  pickupCutoff: z.string(),
  serverNow: z.string(),
  highestBidCents: z.number().int().nullable(),
  minNextBidCents: z.number().int().nullable(),
  /** Book now price (the per-auction cap); a bid at this amount ends bidding at once. */
  maxBidCents: z.number().int().nullable(),
  floorCents: z.number().int().nullish(),
  capCents: z.number().int().nullish(),
  bidCount: z.number().int(),
  rules: z.object({
    maxBidsPerBidder: z.number().int(),
    minIncrementCents: z.number().int(),
    extensionWindowSeconds: z.number().int(),
    extensionSeconds: z.number().int(),
    paymentMinutes: z.number().int(),
  }),
  bids: z.array(
    z.object({
      id: z.uuid(),
      label: z.string(),
      amountCents: z.number().int(),
      placedAt: z.string(),
      mine: z.boolean(),
    }),
  ),
  /** Owner only. "Bidder n" until the offer is paid; then first name + last initial. */
  winner: z
    .object({
      label: z.string(),
      offerStatus: z.enum(["pending", "paid"]),
      firstName: z.string().nullable(),
      lastInitial: z.string().nullable(),
    })
    .nullable(),
  viewer: z
    .object({
      isOwner: z.boolean(),
      bidsPlaced: z.number().int(),
      bidsRemaining: z.number().int(),
      leading: z.boolean(),
      offer: z
        .object({
          status: z.enum(["pending", "paid", "lapsed"]),
          expiresAt: z.string(),
          bookingId: z.uuid().nullable(),
          dailyRateCents: z.number().int(),
          paymentStartedAt: z.string().nullable(),
          /** The open Checkout Session's end, once payment has started. */
          finishPaymentBy: z.string().nullable(),
          /** 1 = the winner; 2+ = the offer passed down to this bidder. */
          rank: z.number().int().nullish(),
        })
        .nullable(),
    })
    .nullable(),
});
export type AuctionState = z.infer<typeof AuctionStateSchema>;

/** public.listing_auctions: the current auction per listing (bid page, live cards). */
export const ListingAuctionSchema = z.object({
  listingId: z.uuid(),
  auctionId: z.uuid(),
  phase: AuctionStateSchema.shape.phase,
  startingPriceCents: z.number().int(),
  highestBidCents: z.number().int().nullable(),
  bidCount: z.number().int(),
  startsAt: z.string(),
  endsAt: z.string(),
});
export type ListingAuction = z.infer<typeof ListingAuctionSchema>;

export const ListingAuctionsSchema = z.object({
  serverNow: z.string(),
  auctions: z.array(ListingAuctionSchema),
});
export type ListingAuctions = z.infer<typeof ListingAuctionsSchema>;

/** GET /api/auctions/live?listings=… accepts at most this many ids (matches the SQL cap). */
export const LIVE_AUCTIONS_MAX_IDS = 60;

/** POST /api/auctions/:id/bids. A daily rate in cents; never charges anything. */
export const PlaceBidRequestSchema = z.strictObject({
  amountCents: z.number().int().positive().max(2_000_000_000),
});

/** Stable codes raised by public.place_bid. */
export const BID_ERROR_STATUS = {
  not_eligible: 403,
  own_auction: 403,
  auction_not_found: 404,
  not_started: 409,
  ended: 409,
  max_bids: 409,
  too_low: 409,
  below_floor: 422,
  above_cap: 422,
  unpaid_balance: 409,
  rate_limited: 429,
} as const;
export type BidErrorCode = keyof typeof BID_ERROR_STATUS;

export const BID_ERROR_MESSAGE: Record<BidErrorCode, string> = {
  not_eligible: "Finish setting up your account to bid.",
  own_auction: "You can't bid on your own auction.",
  auction_not_found: "We couldn't find this auction.",
  not_started: "Bidding hasn't started yet.",
  ended: "Bidding has ended.",
  max_bids: "You've used all your bids for this auction.",
  too_low: "Your bid is below the minimum. Raise it and try again.",
  below_floor: "Your bid is below the lowest allowed rate.",
  above_cap: "Your bid is above the highest allowed rate.",
  unpaid_balance: UNPAID_BALANCE_MESSAGE,
  rate_limited: "You are bidding too fast. Wait a moment and try again.",
};

/** POST /api/auctions/:id/pay. Optional extras, priced by the server at the winning rate. */
export const PayAuctionRequestSchema = CreateBookingRequestSchema.pick({
  handoff: true,
  protection: true,
  installation: true,
  delivery: true,
  pickupSlot: true,
  returnSlot: true,
}).partial();
export type PayAuctionRequest = z.infer<typeof PayAuctionRequestSchema>;

/** public.auction_offer_context (service role). */
export const AuctionOfferContextSchema = z.object({
  auctionId: z.uuid(),
  listingId: z.uuid(),
  startDate: IsoDate,
  endDate: IsoDate,
  quantity: z.number().int(),
  offer: z.object({
    status: z.enum(["pending", "paid", "lapsed"]),
    expiresAt: z.string(),
    dailyRateCents: z.number().int(),
    bookingId: z.uuid().nullable(),
  }),
  bookingStatus: z.string().nullable(),
  sessionStarted: z.boolean(),
});
export type AuctionOfferContext = z.infer<typeof AuctionOfferContextSchema>;

export const PAY_AUCTION_ERROR_STATUS = {
  auction_not_found: 404,
  no_offer: 403,
  offer_expired: 409,
  already_paid: 409,
  extras_locked: 409,
  pickup_only: 422,
  unpaid_balance: 409,
} as const;
export type PayAuctionErrorCode = keyof typeof PAY_AUCTION_ERROR_STATUS;

export const PAY_AUCTION_ERROR_MESSAGE: Record<PayAuctionErrorCode, string> = {
  auction_not_found: "We couldn't find this auction.",
  no_offer: "There's no payment waiting for you on this auction.",
  offer_expired: "Your time to pay for this auction has ended.",
  already_paid: "You've already paid for this auction.",
  extras_locked: "Payment has started, so extras can't change. Continue to payment.",
  pickup_only: "Auction rentals are pickup only for now.",
  unpaid_balance: UNPAID_BALANCE_MESSAGE,
};
