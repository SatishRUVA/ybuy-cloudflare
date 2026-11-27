// Types only: the server validates every request, so the browser bundle doesn't need zod here.
import type { AuctionState, ListingAuctions, PayAuctionRequest } from "@/lib/auctions/schema";
import type { ClockSample } from "@/lib/auctions/view";
import { measureClockOffset } from "@/lib/auctions/view";
import type { CheckoutResponse } from "@/lib/payments/schema";
import type { Quote } from "@/lib/quote/schema";

export class AuctionRequestFailed extends Error {
  constructor(readonly status: number) {
    super(`auction request failed (${status})`);
    this.name = "AuctionRequestFailed";
  }
}

/** A rule the server refused (too_low, max_bids, ended…). Message and minimum come from it. */
export class AuctionRejected extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    readonly minBidCents?: number,
  ) {
    super(message);
    this.name = "AuctionRejected";
  }
}

async function send<T>(url: string, init: RequestInit, fallback: string): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.ok && body) return body as T;
  if (res.status >= 400 && res.status < 500 && body && typeof body.error === "string") {
    throw new AuctionRejected(
      body.error,
      String(body.message ?? fallback),
      res.status,
      typeof body.minBidCents === "number" ? body.minBidCents : undefined,
    );
  }
  throw new AuctionRequestFailed(res.status);
}

const postJson = <T>(url: string, data: unknown, fallback: string) =>
  send<T>(
    url,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) },
    fallback,
  );

/** Auction state plus a clock sample measured on this request. */
export async function fetchAuctionState(
  auctionId: string,
  signal?: AbortSignal,
): Promise<{ state: AuctionState; clock: ClockSample }> {
  const sentAt = Date.now();
  const state = await send<AuctionState>(
    `/api/auctions/${encodeURIComponent(auctionId)}`,
    { signal, cache: "no-store" },
    "We couldn't load this auction.",
  );
  const receivedAt = Date.now();
  return {
    state,
    clock: { offsetMs: measureClockOffset(state.serverNow, sentAt, receivedAt), rttMs: receivedAt - sentAt },
  };
}

export const postBid = (auctionId: string, amountCents: number) =>
  postJson<AuctionState>(
    `/api/auctions/${encodeURIComponent(auctionId)}/bids`,
    { amountCents },
    "We couldn't place your bid.",
  );

export const postAuctionQuote = (auctionId: string, req: PayAuctionRequest) =>
  postJson<{ quote: Quote | null; extrasLocked: boolean }>(
    `/api/auctions/${encodeURIComponent(auctionId)}/quote`,
    req,
    "We couldn't price this.",
  );

export const postAuctionPay = (auctionId: string, req: PayAuctionRequest) =>
  postJson<CheckoutResponse>(
    `/api/auctions/${encodeURIComponent(auctionId)}/pay`,
    req,
    "We couldn't open payment.",
  );

export async function fetchLiveAuctions(
  listingIds: string[],
  signal?: AbortSignal,
): Promise<ListingAuctions & { clock: ClockSample }> {
  const sentAt = Date.now();
  const qs = new URLSearchParams({ listings: listingIds.join(",") });
  const data = await send<ListingAuctions>(`/api/auctions/live?${qs}`, { signal }, "Live bids failed.");
  const receivedAt = Date.now();
  return {
    ...data,
    clock: { offsetMs: measureClockOffset(data.serverNow, sentAt, receivedAt), rttMs: receivedAt - sentAt },
  };
}
