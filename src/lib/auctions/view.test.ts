import type { AuctionState } from "./schema";
import {
  betterClockSample,
  bidViewKind,
  crossedMilestone,
  formatCardTimeLeft,
  formatTimeLeft,
  measureClockOffset,
  parseDollarsToCents,
  paymentDeadline,
  spokenTimeLeft,
} from "./view";

const base: AuctionState = {
  id: "50000000-0000-4000-8000-000000000001",
  listingId: "40000000-0000-4000-8000-000000000001",
  listingTitle: "Folding tables",
  status: "open",
  phase: "live",
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  quantity: 1,
  startingPriceCents: 300,
  startsAt: "2099-03-01T10:00:00Z",
  endsAt: "2099-03-01T12:00:00Z",
  originalEndsAt: "2099-03-01T12:00:00Z",
  latestEndsAt: "2099-03-01T12:10:00Z",
  pickupCutoff: "2099-03-10T08:00:00Z",
  serverNow: "2099-03-01T11:00:00Z",
  highestBidCents: 400,
  minNextBidCents: 500,
  maxBidCents: null,
  bidCount: 1,
  rules: {
    maxBidsPerBidder: 3,
    minIncrementCents: 100,
    extensionWindowSeconds: 120,
    extensionSeconds: 120,
    paymentMinutes: 60,
  },
  bids: [],
  winner: null,
  viewer: { isOwner: false, bidsPlaced: 0, bidsRemaining: 3, leading: false, offer: null },
};
const IN = { signedIn: true, onboarded: true };
const with_ = (patch: Partial<AuctionState>, viewer?: Partial<NonNullable<AuctionState["viewer"]>>) => ({
  ...base,
  ...patch,
  viewer: viewer === undefined ? base.viewer : { ...base.viewer!, ...viewer },
});
const offer = (o: Partial<NonNullable<NonNullable<AuctionState["viewer"]>["offer"]>>) => ({
  status: "pending" as const,
  expiresAt: "2099-03-01T13:00:00Z",
  bookingId: null,
  dailyRateCents: 400,
  paymentStartedAt: null,
  finishPaymentBy: null,
  rank: 1,
  ...o,
});

describe("bidViewKind", () => {
  it("live: signed out, not onboarded, no bid yet, leading, outbid", () => {
    expect(bidViewKind({ ...base, viewer: null }, { signedIn: false, onboarded: false })).toBe("signed_out");
    expect(bidViewKind(base, { signedIn: true, onboarded: false })).toBe("not_onboarded");
    expect(bidViewKind(base, IN)).toBe("live");
    expect(bidViewKind(with_({}, { bidsPlaced: 1, leading: true }), IN)).toBe("leading");
    expect(bidViewKind(with_({}, { bidsPlaced: 1, leading: false }), IN)).toBe("outbid");
  });

  it("the owner always sees the owner view, whatever the phase", () => {
    expect(bidViewKind(with_({}, { isOwner: true }), IN)).toBe("owner");
    expect(bidViewKind(with_({ phase: "offered" }, { isOwner: true }), IN)).toBe("owner");
  });

  it("scheduled, closing, ended and unsold", () => {
    expect(bidViewKind(with_({ phase: "scheduled" }), IN)).toBe("scheduled");
    expect(bidViewKind(with_({ phase: "ended" }, { bidsPlaced: 1 }), IN)).toBe("closing");
    expect(bidViewKind(with_({ phase: "ended" }), IN)).toBe("ended");
    expect(bidViewKind(with_({ phase: "unsold" }), IN)).toBe("unsold");
    expect(bidViewKind({ ...base, phase: "unsold", viewer: null }, { signedIn: false, onboarded: false })).toBe(
      "unsold",
    );
  });

  it("offers: won, passed to the next bidder, paid, lapsed, and didn't win", () => {
    expect(bidViewKind(with_({ phase: "offered" }, { bidsPlaced: 1, offer: offer({}) }), IN)).toBe("won");
    expect(bidViewKind(with_({ phase: "offered" }, { bidsPlaced: 1, offer: offer({ rank: 2 }) }), IN)).toBe(
      "offer_passed",
    );
    expect(bidViewKind(with_({ phase: "sold" }, { bidsPlaced: 1, offer: offer({ status: "paid" }) }), IN)).toBe(
      "paid",
    );
    expect(bidViewKind(with_({ phase: "offered" }, { bidsPlaced: 1, offer: offer({ status: "lapsed" }) }), IN)).toBe(
      "lost",
    );
    expect(bidViewKind(with_({ phase: "sold" }, { bidsPlaced: 2 }), IN)).toBe("lost");
    expect(bidViewKind(with_({ phase: "unsold" }, { bidsPlaced: 2 }), IN)).toBe("lost");
  });
});

describe("paymentDeadline", () => {
  it("is the offer expiry until payment starts, then the session end", () => {
    expect(paymentDeadline(with_({ phase: "offered" }, { offer: offer({}) }))).toEqual({
      kind: "start",
      at: "2099-03-01T13:00:00Z",
    });
    expect(
      paymentDeadline(
        with_(
          { phase: "offered" },
          { offer: offer({ paymentStartedAt: "2099-03-01T12:30:00Z", finishPaymentBy: "2099-03-01T13:00:30Z" }) },
        ),
      ),
    ).toEqual({ kind: "finish", at: "2099-03-01T13:00:30Z" });
    expect(paymentDeadline(base)).toBeNull();
  });
});

describe("clock", () => {
  it("offset is server time minus the round-trip midpoint; the fastest sample wins", () => {
    const t = Date.parse("2099-03-01T11:00:00Z");
    expect(measureClockOffset("2099-03-01T11:00:05Z", t, t + 200)).toBe(4900);
    const slow = { offsetMs: 100, rttMs: 900 };
    const fast = { offsetMs: 50, rttMs: 80 };
    expect(betterClockSample(slow, fast)).toBe(fast);
    expect(betterClockSample(fast, slow)).toBe(fast);
    expect(betterClockSample(null, slow)).toBe(slow);
  });

  it("formats and speaks the time left", () => {
    expect(formatTimeLeft(2 * 3600_000 + 14 * 60_000 + 8_000)).toBe("2h 14m 08s");
    expect(formatTimeLeft(245_000)).toBe("4m 05s");
    expect(formatTimeLeft(8_200)).toBe("9s");
    expect(formatTimeLeft(-5)).toBe("0s");
    expect(spokenTimeLeft(2 * 3600_000 + 14 * 60_000)).toBe("2 hours 14 minutes");
    expect(spokenTimeLeft(60_000)).toBe("1 minute");
    expect(spokenTimeLeft(30_000)).toBe("30 seconds");
  });

  it("announces only when a milestone is crossed, not every second", () => {
    expect(crossedMilestone(301_000, 300_000)).toBe(300_000);
    expect(crossedMilestone(299_000, 298_000)).toBeNull();
    expect(crossedMilestone(61_000, 59_000)).toBe(60_000);
    expect(crossedMilestone(1_000, 0)).toBeNull();
  });
});

describe("formatCardTimeLeft", () => {
  it("is coarse on cards", () => {
    expect(formatCardTimeLeft(2 * 3600_000 + 14 * 60_000 + 30_000)).toBe("2h 14m left");
    expect(formatCardTimeLeft(14 * 60_000 + 59_000)).toBe("14m left");
    expect(formatCardTimeLeft(50_000)).toBe("Ending now");
    expect(formatCardTimeLeft(3 * 86_400_000)).toBe("3d left");
  });
});

describe("parseDollarsToCents", () => {
  it("reads dollar amounts and rejects anything else", () => {
    expect(parseDollarsToCents("12")).toBe(1200);
    expect(parseDollarsToCents("$12.5")).toBe(1250);
    expect(parseDollarsToCents(" 10.90 ")).toBe(1090);
    expect(parseDollarsToCents("12.345")).toBeNull();
    expect(parseDollarsToCents("abc")).toBeNull();
    expect(parseDollarsToCents("")).toBeNull();
  });
});
