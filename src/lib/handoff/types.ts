// Types only (browser-safe): the database decides every state and action; the UI formats them.

export type PickupSlot = { start: string; end: string; full: boolean };
export type PickupSlots = { slots: PickupSlot[]; configured: boolean; timezone: string };

export type LegAction =
  | "on_my_way"
  | "arrived"
  | "issue_pin"
  | "verify_pin"
  | "fallback"
  | "report_no_show"
  | "propose_reschedule"
  | "choose_return_window";

export type HandoffLeg = {
  id: string;
  leg: "pickup" | "return";
  mode: "self" | "delivery";
  status: "scheduled" | "en_route" | "arrived" | "completed" | "missed";
  windowStart: string | null;
  windowEnd: string | null;
  youGive: boolean;
  youReceive: boolean;
  youTravel: boolean;
  onMyWayAt: string | null;
  youArrivedAt: string | null;
  otherArrivedAt: string | null;
  completedAt: string | null;
  completedVia: "pin" | "fallback" | null;
  ownerMissedAt: string | null;
  pin: { expiresAt: string; attemptsLeft: number } | null;
  reschedule: {
    id: string;
    windowStart: string | null;
    windowEnd: string | null;
    respondBy: string;
    proposedByYou: boolean;
  } | null;
  actions: LegAction[];
};

export type BookingAction =
  | "choose_windows"
  | "confirm_installation"
  | "respond_condition"
  | "pickup_condition"
  | "complete_review"
  | "report_damage"
  | "return_review"
  | "report_overdue"
  | "request_early_return"
  | "confirm_hold";

export type HandoffState = {
  bookingId: string;
  status: string;
  role: "renter" | "owner";
  timezone: string;
  needsWindows: boolean;
  noShowParty: "renter" | "owner" | null;
  reviewEndsAt: string | null;
  damageReportedAt: string | null;
  conditionFlagEndsAt: string | null;
  hold: {
    status: string;
    amountCents: number;
    actionDeadline: string | null;
    renewalFailedAt: string | null;
  } | null;
  actions: BookingAction[];
  legs: HandoffLeg[];
  /** Added by GET /api/bookings/:id/handoff from platform_config. */
  photoLimits?: { min: number; max: number };
  clock?: { serverNow: string };
};

export type PinResult = { pin: string; expiresAt: string; attemptsLeft: number };
export type VerifyResult = { ok: true; state: HandoffState } | { ok: false; error: string; attemptsLeft?: number };
