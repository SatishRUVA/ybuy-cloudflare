import { addDaysIso, diffDays } from "@/lib/listing/window";

/**
 * Helpers for the owner bidding screen (docs/listing-rules.md, "Bidding"). They explain and pre-check
 * what listing_save_bidding enforces; the database stays the authority. Every limit is passed in
 * from get_app_config.
 */
export type BidLimits = {
  minStartDays: number;
  floorBps: number;
  capBps: number;
  maxDays: number;
};

export type BidListing = {
  opensOn: string;
  closesOn: string;
  noticeDays: number;
  weekdays: readonly number[];
  blocked: readonly { startsOn: string; endsOn: string }[];
};

const dow = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** Same rounding as the database's apply_bps. */
export const applyBps = (cents: number, bps: number) => Math.floor((cents * bps + 5000) / 10_000);

export const bidRange = (dailyRateCents: number, l: Pick<BidLimits, "floorBps" | "capBps">) => ({
  floorCents: applyBps(dailyRateCents, l.floorBps),
  capCents: applyBps(dailyRateCents, l.capBps),
});

/** First day bids can start: far enough away, inside the window, past the notice. */
export function earliestBidStart(today: string, w: BidListing, l: Pick<BidLimits, "minStartDays">): string {
  const candidates = [addDaysIso(today, l.minStartDays), addDaysIso(today, w.noticeDays), w.opensOn];
  return candidates.reduce((a, b) => (a > b ? a : b));
}

/** Null when bidding can be opened; otherwise the plain reason shown next to the disabled button. */
export function biddingUnavailableReason(today: string, w: BidListing, l: BidLimits): string | null {
  const first = earliestBidStart(today, w, l);
  if (w.closesOn < first) {
    return `Bidding needs dates at least ${l.minStartDays} days away, and your listing closes before then. Renters can still book it right away.`;
  }
  return null;
}

const blockedDay = (w: BidListing, day: string) => w.blocked.some((r) => day >= r.startsOn && day <= r.endsOn);

/** Why these dates can't be opened for bids, or null. The return day may be the day after the window. */
export function bidDatesProblem(
  start: string,
  end: string,
  today: string,
  w: BidListing,
  l: BidLimits,
): string | null {
  if (!start || !end) return "Choose the dates for bidding";
  const days = diffDays(start, end);
  if (days < 1) return "The return day must be after the first day";
  if (days > l.maxDays) return `Bids can cover up to ${l.maxDays} days`;
  if (start < earliestBidStart(today, w, l)) return "Choose a first day further out so renters have time to bid";
  if (start > w.closesOn || end > addDaysIso(w.closesOn, 1)) return "Those dates are outside your listing window";
  if (!w.weekdays.includes(dow(start))) return "That first day is a day you're closed";
  for (let i = 0; i < days; i++) {
    if (blockedDay(w, addDaysIso(start, i))) return "Some of those days are blocked";
  }
  return null;
}

export type QuickPick = { label: string; start: string; end: string; days: number };

/** "Next weekend", "3 days" and "A week" from the earliest allowed day, only where every day is open. */
export function quickPicks(today: string, w: BidListing, l: BidLimits): QuickPick[] {
  const first = earliestBidStart(today, w, l);
  const fits = (start: string, days: number) =>
    bidDatesProblem(start, addDaysIso(start, days), today, w, l) === null;
  const firstFit = (from: string, days: number) => {
    for (let d = from; d <= w.closesOn; d = addDaysIso(d, 1)) if (fits(d, days)) return d;
    return null;
  };
  const out: QuickPick[] = [];
  let sat = first;
  for (let i = 0; i < 7 && dow(sat) !== 6; i++) sat = addDaysIso(sat, 1);
  for (let k = 0; k < 8; k++) {
    const s = addDaysIso(sat, k * 7);
    if (s > w.closesOn) break;
    if (fits(s, 2)) {
      out.push({ label: "Next weekend", start: s, end: addDaysIso(s, 2), days: 2 });
      break;
    }
  }
  for (const [label, days] of [["3 days", 3], ["A week", 7]] as const) {
    if (days > l.maxDays) continue;
    const s = firstFit(first, days);
    if (s) out.push({ label, start: s, end: addDaysIso(s, days), days });
  }
  return out;
}

/** When bidding closes: the day before the first day, as the owner reads it. */
export const bidClosesOn = (start: string) => addDaysIso(start, -1);
