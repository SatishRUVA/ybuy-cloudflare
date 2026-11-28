import { payNowExtra } from "@/lib/payments/pay-now";
import "server-only";
import type Stripe from "stripe";
import { mapBookingDbError } from "@/lib/booking/service";
import { startCheckout, type StartCheckoutResult } from "@/lib/payments/checkout";
import { computeQuote, quoteAmounts } from "@/lib/quote/engine";
import { QuoteInputsSchema, type Quote } from "@/lib/quote/schema";
import type { RpcClient } from "@/lib/search/service";
import {
  AuctionOfferContextSchema,
  AuctionStateSchema,
  BID_ERROR_MESSAGE,
  BID_ERROR_STATUS,
  ListingAuctionsSchema,
  PAY_AUCTION_ERROR_MESSAGE,
  PAY_AUCTION_ERROR_STATUS,
  type AuctionOfferContext,
  type AuctionState,
  type BidErrorCode,
  type ListingAuctions,
  type PayAuctionErrorCode,
  type PayAuctionRequest,
} from "./schema";

export class AuctionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuctionError";
  }
}

export type AuctionFailure = {
  ok: false;
  status: number;
  body: { error: string; message: string } & Record<string, unknown>;
};

type DbError = { message: string; details?: string | null };

const isBidErrorCode = (s: string): s is BidErrorCode => s in BID_ERROR_STATUS;
const isPayErrorCode = (s: string): s is PayAuctionErrorCode => s in PAY_AUCTION_ERROR_STATUS;

function payFailure(code: PayAuctionErrorCode): AuctionFailure {
  return {
    ok: false,
    status: PAY_AUCTION_ERROR_STATUS[code],
    body: { error: code, message: PAY_AUCTION_ERROR_MESSAGE[code], ...payNowExtra(code) },
  };
}

/** Public auction state (the database closes it lazily if due). Null when not found. */
export async function getAuctionState(
  client: RpcClient,
  auctionId: string,
): Promise<AuctionState | null> {
  const { data, error } = await client.rpc("get_auction_state", { target: auctionId });
  if (error) throw new AuctionError(`get_auction_state: ${error.message}`);
  return data == null ? null : AuctionStateSchema.parse(data);
}

/** The current auction of each listing the caller can see (open/offered first, else latest). */
export async function getListingAuctions(
  client: RpcClient,
  listingIds: string[],
): Promise<ListingAuctions> {
  const { data, error } = await client.rpc("listing_auctions", { p_listings: listingIds });
  if (error) throw new AuctionError(`listing_auctions: ${error.message}`);
  return ListingAuctionsSchema.parse(data);
}

/** Maps a place_bid error to an HTTP answer, or null for unexpected errors. */
export function mapBidDbError(error: DbError): AuctionFailure | null {
  const code = error.message.trim();
  if (!isBidErrorCode(code)) return null;
  let minBidCents: number | undefined;
  if (code === "too_low" && error.details) {
    try {
      const parsed = JSON.parse(error.details) as { minBidCents?: unknown };
      if (typeof parsed.minBidCents === "number") minBidCents = parsed.minBidCents;
    } catch {
      // details are informational only
    }
  }
  return {
    ok: false,
    status: BID_ERROR_STATUS[code],
    body: {
      error: code,
      message: BID_ERROR_MESSAGE[code],
      ...(minBidCents !== undefined ? { minBidCents } : {}),
      ...payNowExtra(code),
    },
  };
}

/**
 * Places a bid with the bidder's own session (`client` is RLS-bound; identity comes from the
 * JWT). Every rule runs in public.place_bid under a row lock with database time.
 */
export async function placeBid(
  client: RpcClient,
  auctionId: string,
  amountCents: number,
): Promise<{ ok: true; value: AuctionState } | AuctionFailure> {
  const { data, error } = await client.rpc("place_bid", {
    target: auctionId,
    p_amount_cents: amountCents,
  });
  if (error) {
    const mapped = mapBidDbError(error as DbError);
    if (mapped) return mapped;
    throw new AuctionError(`place_bid: ${error.message}`);
  }
  return { ok: true, value: AuctionStateSchema.parse(data) };
}

const wantsExtras = (req: PayAuctionRequest) =>
  req.handoff === "delivery" ||
  req.protection === true ||
  req.installation === true ||
  // Windows are part of the booking; once a session exists they are fixed too.
  req.pickupSlot !== undefined ||
  req.returnSlot !== undefined;

/** Auctions are pickup-only for now (delivery for auctions is a later feature). */
const asksForDelivery = (req: PayAuctionRequest) => req.handoff === "delivery" || req.delivery !== undefined;

type OfferContext = AuctionOfferContext;

/** The caller's pending offer, or the reason there is none to pay. */
async function loadPendingOffer(
  admin: RpcClient,
  renterId: string,
  auctionId: string,
): Promise<{ ok: true; ctx: OfferContext; bookingId: string } | AuctionFailure> {
  const { data, error } = await admin.rpc("auction_offer_context", {
    target: auctionId,
    renter: renterId,
  });
  if (error) {
    const code = error.message.trim();
    if (isPayErrorCode(code)) return payFailure(code);
    throw new AuctionError(`auction_offer_context: ${error.message}`);
  }
  const ctx = AuctionOfferContextSchema.parse(data);
  if (ctx.offer.status === "paid") return payFailure("already_paid");
  if (
    ctx.offer.status !== "pending" ||
    ctx.bookingStatus !== "pending_payment" ||
    !ctx.offer.bookingId
  ) {
    return payFailure("offer_expired");
  }
  return { ok: true, ctx, bookingId: ctx.offer.bookingId };
}

/**
 * Prices the offer with the chosen extras through the quote engine at the winning daily rate
 * (no multi-day discount). The auction's own reservation holds the units.
 */
async function priceOffer(
  reader: RpcClient,
  ctx: OfferContext,
  req: PayAuctionRequest,
  today: string,
): Promise<{ ok: true; quote: Quote } | AuctionFailure> {
  const inputs = await reader.rpc("get_quote_inputs", {
    target: ctx.listingId,
    start_date: ctx.startDate,
    end_date: ctx.endDate,
  });
  if (inputs.error) throw new AuctionError(`get_quote_inputs: ${inputs.error.message}`);
  if (inputs.data == null) return payFailure("auction_not_found");
  const facts = QuoteInputsSchema.parse(inputs.data);
  const priced = computeQuote(
    {
      ...facts,
      dailyRateCents: ctx.offer.dailyRateCents,
      discountTiers: [],
      unitsAvailable: ctx.quantity,
    },
    {
      listingId: ctx.listingId,
      startDate: ctx.startDate,
      endDate: ctx.endDate,
      quantity: ctx.quantity,
      handoff: "pickup",
      extras: {
        installation: req.installation === true,
        protection: req.protection === true,
      },
    },
    today,
  );
  if (!priced.ok) return { ok: false, status: priced.status, body: priced.body };
  return { ok: true, quote: priced.quote };
}

/**
 * The winner's price before paying: the server quote at the winning rate with the chosen
 * extras. `extrasLocked` is true once a Checkout Session exists (extras can't change then).
 */
export async function quoteAuction(
  reader: RpcClient,
  admin: RpcClient,
  renterId: string,
  auctionId: string,
  req: PayAuctionRequest,
  opts: { today: string },
): Promise<
  { ok: true; value: { quote: Quote | null; extrasLocked: boolean } } | AuctionFailure
> {
  if (asksForDelivery(req)) return payFailure("pickup_only");
  const offer = await loadPendingOffer(admin, renterId, auctionId);
  if (!offer.ok) return offer;
  // The booking's amounts are fixed once a session exists; the UI just continues to payment.
  if (offer.ctx.sessionStarted) return { ok: true, value: { quote: null, extrasLocked: true } };
  const priced = await priceOffer(reader, offer.ctx, req, opts.today);
  if (!priced.ok) return priced;
  return { ok: true, value: { quote: priced.quote, extrasLocked: false } };
}

/**
 * The winner's "Pay now", allowed any time before the offer expires. Reuses the Phase 4 Checkout
 * flow on the offer's booking: the session lasts the normal 30 minutes from now and
 * startCheckout extends the offer and its hold to the session end (public.auction_start_payment,
 * once per offer, capped before the pickup cutoff). Auctions are pickup-only for now.
 *
 * With no Checkout Session yet, the booking always gets exactly the extras chosen in this
 * request (including none): public.auction_rebook swaps in a booking priced by the quote engine
 * at the winning daily rate, replacing extras saved by an earlier attempt that failed before
 * Stripe opened a session. Once a session exists the amounts are fixed: the open session is
 * reused and changing extras is `extras_locked`. `reader` is RLS-bound, `admin` the service role.
 */
export async function payAuction(
  reader: RpcClient,
  admin: RpcClient,
  stripe: Stripe,
  renterId: string,
  auctionId: string,
  req: PayAuctionRequest,
  opts: { siteUrl: string; nowMs: number; today: string; paymentMethodConfig?: string },
): Promise<StartCheckoutResult | AuctionFailure> {
  if (asksForDelivery(req)) return payFailure("pickup_only");
  const offer = await loadPendingOffer(admin, renterId, auctionId);
  if (!offer.ok) return offer;
  const { ctx } = offer;

  let bookingId = offer.bookingId;
  if (ctx.sessionStarted) {
    if (wantsExtras(req)) return payFailure("extras_locked");
  } else {
    const priced = await priceOffer(reader, ctx, req, opts.today);
    if (!priced.ok) return priced;
    const rebooked = await admin.rpc("auction_rebook", {
      target: auctionId,
      renter: renterId,
      amounts: quoteAmounts(priced.quote),
      quote: priced.quote,
      handoff: "pickup",
      protection: req.protection === true,
      installation: req.installation === true,
      delivery_type: null,
      delivery_street: null,
      delivery_unit: null,
      delivery_postal_code: null,
      drop_off_slot: null,
      return_slot: null,
      pickup_window: req.pickupSlot ?? null,
      return_window: req.returnSlot ?? null,
    });
    if (rebooked.error) {
      const code = rebooked.error.message.trim();
      if (isPayErrorCode(code)) return payFailure(code);
      const mapped = mapBookingDbError(rebooked.error as DbError);
      if (mapped) return mapped;
      throw new AuctionError(`auction_rebook: ${rebooked.error.message}`);
    }
    bookingId = (rebooked.data as { id: string }).id;
  }

  const result = await startCheckout(admin, stripe, renterId, bookingId, {
    siteUrl: opts.siteUrl,
    nowMs: opts.nowMs,
    paymentMethodConfig: opts.paymentMethodConfig,
  });
  if (!result.ok && result.body.error === "hold_expired") return payFailure("offer_expired");
  if (!result.ok && result.body.error === "unpaid_balance") return payFailure("unpaid_balance");
  return result;
}
