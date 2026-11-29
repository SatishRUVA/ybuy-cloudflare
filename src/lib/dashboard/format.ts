import { Banknote, CalendarX2, CircleAlert, CircleCheck, CircleX, Clock, FilePen, PackageCheck, PackageOpen, Truck, ClipboardCheck, Gavel, Pause, Archive, Trophy, TrendingUp, type LucideIcon } from "lucide-react";
import type {
  DashboardBookingStatus,
  DashboardListingStatus,
  HandoffWindow,
  MoneyFlag,
  NextAction,
  RenterBid,
} from "./schema";
import { formatClock, formatShortDate, formatWindow } from "@/components/booking/format";

/** Labels only: the server decides every status and next action; these just name them. */
type Tone = "neutral" | "info" | "success" | "warning" | "error";
type Pill = { label: string; tone: Tone; icon: LucideIcon };

/** Phase 9d: money labels on booking cards, worded for the viewer's role. */
export const MONEY_FLAG: Record<MoneyFlag, { renter: string; owner: string; tone: Tone; icon: LucideIcon }> = {
  damage_claim: { renter: "Damage claim open", owner: "Damage claim open", tone: "warning", icon: CircleAlert },
  late_fee: { renter: "Late fee", owner: "Late fee", tone: "info", icon: Clock },
  charge_needs_action: { renter: "Confirm a charge", owner: "Charge waiting on renter's bank", tone: "warning", icon: CircleAlert },
  unpaid_charge: { renter: "Unpaid charge", owner: "Renter owes a charge", tone: "error", icon: Banknote },
};

export const BOOKING_STATUS: Record<DashboardBookingStatus, Pill> = {
  pending_payment: { label: "Payment pending", tone: "warning", icon: Clock },
  confirmed: { label: "Confirmed", tone: "success", icon: CircleCheck },
  ready: { label: "Ready for pickup", tone: "success", icon: PackageCheck },
  in_progress: { label: "In progress", tone: "info", icon: PackageOpen },
  return_due: { label: "Return due", tone: "warning", icon: Truck },
  overdue: { label: "Overdue", tone: "error", icon: CircleAlert },
  owner_review: { label: "Owner reviewing", tone: "info", icon: ClipboardCheck },
  completed: { label: "Completed", tone: "neutral", icon: CircleCheck },
  no_show: { label: "No-show", tone: "neutral", icon: CircleX },
  unresolved: { label: "Needs resolution", tone: "warning", icon: CircleAlert },
  cancelled: { label: "Cancelled", tone: "neutral", icon: CircleX },
  expired: { label: "Expired", tone: "neutral", icon: CircleX },
};

export const LISTING_STATUS: Record<DashboardListingStatus, Pill> = {
  draft: { label: "Draft", tone: "neutral", icon: FilePen },
  pending_review: { label: "Pending review", tone: "warning", icon: Clock },
  published: { label: "Published", tone: "success", icon: CircleCheck },
  paused: { label: "Paused", tone: "warning", icon: Pause },
  closed: { label: "Closed", tone: "neutral", icon: CalendarX2 },
  archived: { label: "Archived", tone: "neutral", icon: Archive },
};

export const BID_STATE: Record<RenterBid["state"], Pill> = {
  leading: { label: "Leading", tone: "success", icon: TrendingUp },
  outbid: { label: "Outbid", tone: "warning", icon: Gavel },
  won: { label: "Won", tone: "success", icon: Trophy },
  lost: { label: "Lost", tone: "neutral", icon: CircleX },
};

export const AUCTION_PHASE: Record<string, Pill> = {
  scheduled: { label: "Scheduled", tone: "info", icon: Clock },
  live: { label: "Live", tone: "success", icon: Gavel },
  ended: { label: "Ended, closing", tone: "neutral", icon: Clock },
  offered: { label: "Awaiting winner payment", tone: "warning", icon: Clock },
  sold: { label: "Sold", tone: "success", icon: CircleCheck },
  unsold: { label: "Unsold", tone: "neutral", icon: CircleX },
  cancelled: { label: "Cancelled", tone: "neutral", icon: CircleX },
};

export const NEXT_ACTION: Record<NextAction, string | null> = {
  continue_payment: "Complete payment to keep your dates",
  choose_windows: "Choose your pickup and return windows",
  prepare_handoff: "Get ready for pickup or delivery",
  return_item: "Return the item on time",
  return_overdue: "Your return is overdue. Return the item as soon as you can",
  resolve_handoff: "A missed handoff wasn't resolved. Our team will contact you",
  none: null,
};

export function handoffSummary(handoff: "pickup" | "delivery", windows: HandoffWindow[]): string {
  if (handoff === "pickup") return "Pickup";
  if (windows.length === 0) return "Delivery";
  const parts = windows.map(
    (w) =>
      `${w.leg === "drop_off" ? "Drop-off" : "Return"} ${formatShortDate(w.date)}, ${formatWindow(w.start, w.end)}`,
  );
  return `Delivery · ${parts.join(" · ")}`;
}

/**
 * "Nov 28, 3:30pm" in the given time zone, or the runtime's own zone when none is given. Render it
 * through <LocalTime> (not directly in JSX): the server's zone differs from the viewer's.
 */
export function formatDateTime(iso: string, timeZone?: string): string {
  const d = new Date(iso);
  const parts = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("month")} ${get("day")}, ${formatClock(`${get("hour")}:${get("minute")}`)}`;
}

/** Whole pages for a total; at least 1. */
export const pageCount = (total: number, size: number) => Math.max(1, Math.ceil(total / size));
