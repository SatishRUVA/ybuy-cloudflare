/**
 * Pure helpers for the live bidding UI (screen 06). No business rules live here: every amount,
 * limit and status comes from the server's auction state; these only pick what to show.
 */
import type { AuctionState } from "./schema";

/**
 * Device clock offset from one request: serverNow minus the midpoint of the round trip.
 * Server time ≈ Date.now() + offset.
 */
export function measureClockOffset(serverNowIso: string, sentAtMs: number, receivedAtMs: number) {
  return Date.parse(serverNowIso) - (sentAtMs + receivedAtMs) / 2;
}

/** Keeps the estimate from the fastest round trip (least uncertain). */
export type ClockSample = { offsetMs: number; rttMs: number };
export function betterClockSample(prev: ClockSample | null, next: ClockSample): ClockSample {
  return !prev || next.rttMs <= prev.rttMs ? next : prev;
}

/** "2h 14m 08s", "4m 05s", "9s". Never negative. */
export function formatTimeLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (h > 0) return `${h}h ${pad(m)}m ${pad(s)}s`;
  if (m > 0) return `${m}m ${pad(s)}s`;
  return `${s}s`;
}

/** Spoken form: "2 hours 14 minutes", "4 minutes", "30 seconds". */
export function spokenTimeLeft(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (h > 0) return [unit(h, "hour"), m ? unit(m, "minute") : ""].filter(Boolean).join(" ");
  if (m > 0) return unit(m, "minute");
  return unit(s, "second");
}

/** Moments worth announcing to screen readers (polite), in milliseconds left. */
export const COUNTDOWN_MILESTONES_MS = [
  60 * 60_000,
  30 * 60_000,
  10 * 60_000,
  5 * 60_000,
  2 * 60_000,
  60_000,
  30_000,
  10_000,
] as const;

/** The milestone crossed between two ticks (prev > m >= next), or null. */
export function crossedMilestone(prevMs: number, nextMs: number): number | null {
  for (const m of COUNTDOWN_MILESTONES_MS) {
    if (prevMs > m && nextMs <= m && nextMs > 0) return m;
  }
  return null;
}

export type BidViewKind =
  | "owner"
  | "scheduled"
  | "signed_out"
  | "not_onboarded"
  | "live"
  | "leading"
  | "outbid"
  | "closing"
  | "won"
  | "offer_passed"
  | "paid"
  | "lost"
  | "unsold"
  | "ended";

export type ViewerAuth = { signedIn: boolean; onboarded: boolean };

/** Which of the screen 06 states the viewer is in. */
export function bidViewKind(state: AuctionState, auth: ViewerAuth): BidViewKind {
  const v = state.viewer;
  if (v?.isOwner) return "owner";
  if (state.phase === "scheduled" || state.phase === "live") {
    if (state.phase === "scheduled") return "scheduled";
    if (!auth.signedIn || !v) return "signed_out";
    if (!auth.onboarded) return "not_onboarded";
    if (v.bidsPlaced === 0) return "live";
    return v.leading ? "leading" : "outbid";
  }
  if (state.phase === "ended") return v && v.bidsPlaced > 0 ? "closing" : "ended";
  const offer = v?.offer ?? null;
  if (offer?.status === "paid") return "paid";
  if (offer?.status === "pending") return (offer.rank ?? 1) > 1 ? "offer_passed" : "won";
  if (offer?.status === "lapsed") return "lost";
  if (v && v.bidsPlaced > 0) return "lost";
  return state.phase === "unsold" ? "unsold" : "ended";
}

/** Bidding was extended past its original end (anti-sniping). */
export const isExtended = (state: AuctionState) =>
  Date.parse(state.endsAt) > Date.parse(state.originalEndsAt);

/** The deadline the winner is racing: payment start, or the open session's end once started. */
export function paymentDeadline(state: AuctionState): { kind: "start" | "finish"; at: string } | null {
  const offer = state.viewer?.offer;
  if (!offer || offer.status !== "pending") return null;
  if (offer.paymentStartedAt) return { kind: "finish", at: offer.finishPaymentBy ?? offer.expiresAt };
  return { kind: "start", at: offer.expiresAt };
}

/** "12.5" / "$12.50" → 1250. Null when it isn't a money amount. Rules are checked by the server. */
export function parseDollarsToCents(input: string): number | null {
  const m = /^\s*\$?\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$/.exec(input);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

/** 1250 → "12.50" for the input field. */
export const centsToInput = (cents: number) => (cents / 100).toFixed(2);

/** Card copy: "2h 14m left", "14m left", "Ending now". */
export function formatCardTimeLeft(ms: number): string {
  if (ms <= 60_000) return "Ending now";
  const mins = Math.floor(ms / 60_000);
  const h = Math.floor(mins / 60);
  if (h >= 24) return `${Math.floor(h / 24)}d left`;
  return h > 0 ? `${h}h ${mins % 60}m left` : `${mins}m left`;
}
