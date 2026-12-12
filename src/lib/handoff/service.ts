import "server-only";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";

/**
 * Phase 8a handoff actions. Every rule (who, when, window, hold, PIN) is enforced by the
 * SECURITY DEFINER functions, which read auth.uid() and now(); routes only validate the request
 * shape and map error codes. Callers pass an RLS-bound (user session) client.
 */
const Photos = z.array(z.string().min(1).max(300)).max(20).optional();
const Note = z.string().trim().max(2000).optional();
const Timestamp = z.iso.datetime({ offset: true });
const SlotChoice = z
  .strictObject({ slotStart: Timestamp.optional(), deliverySlotId: z.uuid().optional() })
  .refine((v) => (v.slotStart === undefined) !== (v.deliverySlotId === undefined), {
    message: "Choose one window.",
  });

type Action = { fn: string; body: z.ZodType; args: (target: string, body: never) => Record<string, unknown> };

/** POST /api/bookings/:id/legs/:leg/:action — `target` is the leg id. */
export const LEG_ACTIONS: Record<string, Action> = {
  "on-my-way": { fn: "mark_on_my_way", body: z.strictObject({}), args: (t) => ({ p_leg: t }) },
  arrived: { fn: "mark_arrived", body: z.strictObject({}), args: (t) => ({ p_leg: t }) },
  pin: { fn: "issue_handoff_pin", body: z.strictObject({}), args: (t) => ({ p_leg: t }) },
  verify: {
    fn: "verify_handoff_pin",
    body: z.strictObject({ pin: z.string().regex(/^\d{6}$/) }),
    args: (t, b: { pin: string }) => ({ p_leg: t, p_pin: b.pin }),
  },
  fallback: {
    fn: "confirm_handoff_fallback",
    body: z.strictObject({ note: Note, photos: Photos }),
    args: (t, b: { note?: string; photos?: string[] }) => ({ p_leg: t, p_note: b.note ?? null, p_photos: b.photos ?? null }),
  },
  "no-show": { fn: "report_no_show", body: z.strictObject({}), args: (t) => ({ p_leg: t }) },
  reschedule: {
    fn: "propose_reschedule",
    body: SlotChoice,
    args: (t, b: { slotStart?: string; deliverySlotId?: string }) => ({
      p_leg: t,
      p_slot_start: b.slotStart ?? null,
      p_delivery_slot: b.deliverySlotId ?? null,
    }),
  },
};

/** POST /api/bookings/:id/handoff/:action — `target` is the booking id. */
export const BOOKING_ACTIONS: Record<string, Action> = {
  windows: {
    fn: "choose_booking_windows",
    body: z
      .strictObject({ pickupSlot: Timestamp.optional(), returnSlot: Timestamp.optional() })
      .refine((v) => v.pickupSlot !== undefined || v.returnSlot !== undefined),
    args: (t, b: { pickupSlot?: string; returnSlot?: string }) => ({
      target: t,
      p_pickup: b.pickupSlot ?? null,
      p_return: b.returnSlot ?? null,
    }),
  },
  condition: {
    fn: "submit_condition_report",
    body: z.strictObject({ kind: z.enum(["pickup_condition", "return_review"]), note: Note, photos: Photos }),
    args: (t, b: { kind: string; note?: string; photos?: string[] }) => ({
      target: t,
      p_kind: b.kind,
      p_note: b.note ?? null,
      p_photos: b.photos ?? null,
    }),
  },
  "respond-condition": {
    fn: "respond_condition",
    body: z.strictObject({ accept: z.boolean(), note: Note, photos: Photos }),
    args: (t, b: { accept: boolean; note?: string; photos?: string[] }) => ({
      target: t,
      p_accept: b.accept,
      p_note: b.note ?? null,
      p_photos: b.photos ?? null,
    }),
  },
  installation: { fn: "confirm_installation", body: z.strictObject({}), args: (t) => ({ target: t }) },
  "complete-review": { fn: "complete_owner_review", body: z.strictObject({}), args: (t) => ({ target: t }) },
  overdue: {
    fn: "report_overdue",
    body: z.strictObject({ note: Note, photos: Photos }),
    args: (t, b: { note?: string; photos?: string[] }) => ({ target: t, p_note: b.note ?? null, p_photos: b.photos ?? null }),
  },
  "early-return": {
    fn: "request_early_return",
    body: SlotChoice,
    args: (t, b: { slotStart?: string; deliverySlotId?: string }) => ({
      target: t,
      p_slot_start: b.slotStart ?? null,
      p_delivery_slot: b.deliverySlotId ?? null,
    }),
  },
  "respond-reschedule": {
    fn: "respond_reschedule",
    body: z.strictObject({ proposalId: z.uuid(), accept: z.boolean() }),
    args: (_t, b: { proposalId: string; accept: boolean }) => ({ p_proposal: b.proposalId, p_accept: b.accept }),
  },
};

const LossKind = z.enum(["repair", "replacement"]);

/**
 * POST /api/bookings/:id/damage-claim (file) and /damage-claim/:action — `target` is the booking
 * id (one claim per booking). Caps, windows and who may act are checked by the database.
 */
export const CLAIM_ACTIONS: Record<string, Action> = {
  file: {
    fn: "file_damage_claim",
    body: z.strictObject({
      amountCents: z.number().int().positive().max(100_000_000),
      description: z.string().trim().min(1).max(2000),
      photos: z.array(z.string().min(1).max(300)).max(20),
      lossKind: LossKind.optional(),
    }),
    args: (t, b: { amountCents: number; description: string; photos: string[]; lossKind?: string }) => ({
      target: t,
      p_amount: b.amountCents,
      p_description: b.description,
      p_photos: b.photos,
      p_loss_kind: b.lossKind ?? null,
    }),
  },
  respond: {
    fn: "respond_damage_claim",
    body: z.strictObject({ response: z.enum(["accept", "dispute"]), note: Note }),
    args: (t, b: { response: string; note?: string }) => ({ target: t, p_response: b.response, p_note: b.note ?? null }),
  },
  withdraw: { fn: "withdraw_damage_claim", body: z.strictObject({}), args: (t) => ({ target: t }) },
  evidence: {
    fn: "add_damage_claim_evidence",
    body: z
      .strictObject({
        kind: z.enum(["repair_quote", "invoice", "receipt", "comparable_listing"]),
        path: z.string().min(1).max(300).optional(),
        url: z.url({ protocol: /^https$/ }).max(2000).optional(),
        amountCents: z.number().int().min(0).max(100_000_000).optional(),
        note: z.string().trim().max(500).optional(),
      })
      .refine((v) => (v.path === undefined) !== (v.url === undefined))
      .refine((v) => v.kind !== "comparable_listing" || v.url !== undefined),
    args: (t, b: { kind: string; path?: string; url?: string; amountCents?: number; note?: string }) => ({
      target: t,
      p_kind: b.kind,
      p_path: b.path ?? null,
      p_url: b.url ?? null,
      p_amount: b.amountCents ?? null,
      p_note: b.note ?? null,
    }),
  },
  note: {
    fn: "damage_claim_renter_note",
    body: z.strictObject({ note: z.string().trim().min(1).max(2000) }),
    args: (t, b: { note: string }) => ({ target: t, p_note: b.note }),
  },
};

const MESSAGES: Record<string, string> = {
  unauthorized: "Sign in to continue.",
  booking_not_found: "We couldn't find that booking.",
  not_allowed: "That isn't available right now.",
  hold_required: "The security hold must be in place first.",
  not_receiver: "Only the person receiving the item can show the PIN.",
  not_giver: "Only the person handing over the item can enter the PIN.",
  invalid_pin: "Enter the 6-digit PIN.",
  no_pin: "Ask the other person to show their PIN first.",
  pin_expired: "That PIN has expired. Ask for a new one.",
  pin_locked: "Too many wrong tries. Ask for a new PIN.",
  pin_used: "This handoff is already done.",
  already_confirmed: "You've already confirmed. Waiting for the other person.",
  too_early: "You can report this once the window and grace period are over.",
  not_arrived: "Tap “I've arrived” during the window to report a no-show.",
  both_arrived: "You both checked in. Use the PIN or the backup confirmation.",
  use_report_overdue: "Report a late return instead.",
  pickup_slot_invalid: "That window isn't available. Choose another.",
  pickup_slot_full: "That window just filled up. Choose another.",
  slot_invalid: "That window isn't available. Choose another.",
  slot_full: "That window just filled up. Choose another.",
  invalid_dates: "Choose a later return date within the allowed rental period.",
  dates_unavailable: "Those dates are no longer available.",
  outside_window: "The listing isn't available through that return date.",
  price_changed: "The price changed. Review the updated quote.",
  extension_pending: "An extension is already waiting for a response.",
  extension_closed: "This extension request has closed.",
  extension_not_found: "We couldn't find that extension.",
  extension_needs_support: "Contact Support to extend this booking.",
  extension_payment_unavailable: "Card payments for extensions aren't available yet.",
  slot_outside_rental: "Choose a window within the rental.",
  windows_not_needed: "Windows are already set for this booking.",
  proposal_closed: "That request has closed.",
  own_proposal: "Waiting for the other person to answer.",
  not_earlier: "Choose a window before the current return.",
  photo_count: "Add the required number of photos.",
  photo_invalid: "One of the photos couldn't be used. Upload it again.",
  note_required: "Describe what happened.",
  invalid_request: "Check your request and try again.",
  invalid_timezone: "Choose a valid time zone.",
  invalid_hours: "Check the pickup hours.",
  listing_not_found: "We couldn't find that listing.",
  stale: "This listing changed elsewhere. Reload and try again.",
  thread_closed: "Messages open once the booking is paid.",
  invalid_message: "Write a message (it can be up to the allowed length).",
  rate_limited: "You are sending too fast. Wait a moment.",
  message_not_found: "We couldn't find that message.",
  profile_not_found: "We couldn't find that person.",
  blocked_pair: "You can't contact this person.",
  own_message: "You can't report your own message.",
  critical_locked: "This alert can't be turned off.",
  claim_exists: "A damage claim was already filed for this booking.",
  claim_not_found: "There's no damage claim for this booking.",
  claim_closed: "This claim can't be changed any more.",
  claim_too_small: "The amount is below the smallest claim.",
  claim_above_max: "The amount is above the most you can claim for this booking.",
  loss_kind_required: "Say whether it needs a repair or a replacement.",
  response_window_closed: "The time to respond has passed.",
  evidence_required: "Add a repair quote, invoice, receipt or comparable listing first.",
  review_not_open: "You can review once the booking is completed.",
  review_window_closed: "The review window has closed.",
  invalid_review: "Choose 1 to 5 stars and keep your note within the limit.",
  review_exists: "You've already reviewed this booking.",
  unknown_zip: "We don't recognise that ZIP code.",
  too_many_requests: "You have too many open requests. Close one first.",
  request_closed: "This request is no longer open.",
  request_full: "This request already has enough replies.",
  own_request: "You can't reply to your own request.",
  already_replied: "You've already replied with that listing.",
  deletion_blocked: "Finish your open rentals, auctions, payouts, claims and balances first.",
  account_deleted: "This account has already been deleted.",
};

const STATUS: Record<string, number> = {
  unauthorized: 401,
  booking_not_found: 404,
  listing_not_found: 404,
  not_receiver: 403,
  not_giver: 403,
  pickup_slot_full: 409,
  slot_full: 409,
  dates_unavailable: 409,
  price_changed: 409,
  extension_pending: 409,
  extension_closed: 409,
  extension_not_found: 404,
  pin_used: 409,
  already_confirmed: 409,
  proposal_closed: 409,
  stale: 409,
  rate_limited: 429,
  message_not_found: 404,
  profile_not_found: 404,
  blocked_pair: 403,
  claim_not_found: 404,
  claim_exists: 409,
  claim_closed: 409,
  response_window_closed: 409,
  review_exists: 409,
  already_replied: 409,
  request_closed: 409,
  request_full: 409,
};

export class HandoffError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail?: Record<string, unknown>,
  ) {
    super(code);
  }
  get status() {
    return this.code === "failed" ? 502 : (STATUS[this.code] ?? 422);
  }
  toBody() {
    return {
      error: this.code,
      message: MESSAGES[this.code] ?? "Something went wrong. Try again.",
      ...(this.detail ? { detail: this.detail } : {}),
    };
  }
}

function failure(error: { message: string; details?: string | null }): HandoffError {
  const code = /^[a-z_]+$/.test(error.message) ? error.message : "failed";
  if (code === "failed") console.error("[handoff] rpc failed", error.message);
  let detail: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = error.details ? JSON.parse(error.details) : undefined;
    if (parsed && typeof parsed === "object") detail = parsed as Record<string, unknown>;
  } catch {
    detail = undefined;
  }
  return new HandoffError(code, detail);
}

export async function callRpc(db: RpcClient, fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw failure(error as { message: string; details?: string | null });
  return data;
}

/** Validates and runs one action. Throws HandoffError (invalid_request for a bad body). */
export async function runAction(db: RpcClient, action: Action, target: string, body: unknown) {
  const parsed = action.body.safeParse(body ?? {});
  if (!parsed.success) throw new HandoffError("invalid_request");
  return callRpc(db, action.fn, action.args(target, parsed.data as never));
}

export const getHandoffState = (db: RpcClient, bookingId: string) =>
  callRpc(db, "get_handoff_state", { target: bookingId });

export const PickupHoursSchema = z.strictObject({
  timezone: z.string().min(1).max(64).nullable(),
  hours: z
    .array(
      z.strictObject({
        weekday: z.number().int().min(0).max(6),
        open: z.string().regex(/^\d{2}:\d{2}$/),
        close: z.string().regex(/^\d{2}:\d{2}$/),
        capacity: z.number().int().min(1).optional(),
      }),
    )
    .max(42),
  expectedUpdatedAt: z.string().nullable().optional(),
});

export const savePickupHours = (db: RpcClient, listingId: string, input: z.infer<typeof PickupHoursSchema>) =>
  callRpc(db, "listing_save_pickup_hours", {
    target: listingId,
    p_timezone: input.timezone,
    p_hours: input.hours,
    p_expected_updated_at: input.expectedUpdatedAt ?? null,
  });
