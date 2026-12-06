import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getAuctionState, getListingAuctions } from "@/lib/auctions/service";
import { AppConfigSchema } from "@/lib/api/schemas/config";
import { calendarDateIn, runtimeTimeZone } from "@/lib/time/format";
import {
  ListingLocksSchema,
  PublishResultSchema,
  type BasicsInput,
  type BiddingInput,
  type AvailabilityInput,
  type HandoffInput,
  type PhotosInput,
  type PricingInput,
  type PublishResult,
  type SaveStepId,
  type StepError,
  type WizardConfig,
  type WizardData,
  errorMessage,
} from "@/lib/api/schemas/owner-listing";

/**
 * Server-side service for the owner wizard. Every write goes through the 6a RPCs as the signed-in
 * owner (RLS and `owner_listing_for_write` decide access); this module only maps shapes and errors.
 */
export class OwnerListingError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail?: Record<string, unknown>,
  ) {
    super(code);
  }
  toBody(): StepError {
    return { error: this.code, message: errorMessage(this.code), ...(this.detail ? { detail: this.detail } : {}) };
  }
  get status(): number {
    if (this.code === "unauthorized") return 401;
    if (this.code === "listing_not_found") return 404;
    if (this.code === "stale" || this.code.startsWith("locked_"))
      return 409;
    // Codes raised by the RPCs are fixable input (422); anything unexpected is a 502.
    return this.code === "failed" ? 502 : 422;
  }
}

type RpcError = { message: string; details?: string | null };
function rpcFailure(error: RpcError): OwnerListingError {
  let detail: Record<string, unknown> | undefined;
  try {
    const parsed: unknown = error.details ? JSON.parse(error.details) : undefined;
    if (parsed && typeof parsed === "object") detail = parsed as Record<string, unknown>;
  } catch {
    detail = undefined;
  }
  const code = /^[a-z_]+$/.test(error.message) ? error.message : "failed";
  if (code === "failed") console.error("[owner-listings] rpc failed", error.message);
  return new OwnerListingError(code, detail);
}

async function rpc(db: SupabaseClient, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw rpcFailure(error);
  return data as Record<string, unknown> | null;
}

/** Creates an empty draft owned by the caller. */
/**
 * Returns the owner's newest untouched draft (no title, no photos), if any. Opening
 * /owner/listings/new reuses it instead of creating another empty draft, so link prefetches,
 * reloads and the back button don't pile up "Untitled listing" rows.
 */
export async function findEmptyDraft(db: SupabaseClient, ownerId: string): Promise<string | null> {
  const { data } = await db
    .from("listings")
    .select("id, title, listing_photos(count)")
    .eq("owner_id", ownerId)
    .eq("status", "draft")
    .order("created_at", { ascending: false })
    .limit(10);
  const rows = (data ?? []) as { id: string; title: string | null; listing_photos: { count: number }[] }[];
  const empty = rows.find((r) => !r.title?.trim() && (r.listing_photos?.[0]?.count ?? 0) === 0);
  return empty?.id ?? null;
}

export async function createDraft(db: SupabaseClient): Promise<{ id: string }> {
  const data = await rpc(db, "listing_draft_create", {});
  const id = data?.id;
  if (typeof id !== "string") throw new OwnerListingError("failed");
  return { id };
}

type StepOutput = { updatedAt: string; status?: string; outcome?: string; tierLabel?: string };
const stamp = (data: Record<string, unknown> | null): StepOutput => ({
  updatedAt: String(data?.updatedAt ?? ""),
  ...(typeof data?.status === "string" ? { status: data.status } : {}),
  ...(typeof data?.outcome === "string" ? { outcome: data.outcome } : {}),
  ...(typeof data?.tierLabel === "string" ? { tierLabel: data.tierLabel } : {}),
});

const time = (v: string | null) => (v ? `${v}:00` : null);

export async function saveBasics(db: SupabaseClient, id: string, i: BasicsInput) {
  return stamp(
    await rpc(db, "listing_save_basics", {
      target: id,
      p_title: i.title,
      p_description: i.description,
      p_category_id: i.categoryId,
      p_item_value_cents: i.itemValueCents,
      p_expected_updated_at: i.expectedUpdatedAt ?? null,
    }),
  );
}

export async function savePhotos(db: SupabaseClient, id: string, i: PhotosInput) {
  const data = await rpc(db, "listing_photos_commit", {
    target: id,
    p_paths: i.paths,
    p_expected_updated_at: i.expectedUpdatedAt ?? null,
  });
  const orphans = Array.isArray(data?.orphans) ? (data.orphans as string[]) : [];
  return { ...stamp(data), orphans };
}

export async function savePricing(db: SupabaseClient, id: string, i: PricingInput) {
  const saved = stamp(
    await rpc(db, "listing_save_pricing", {
      target: id,
      p_daily_rate_cents: i.dailyRateCents,
      p_quantity: i.quantity,
      p_weekly_discount_bps: i.weeklyDiscountBps,
      p_monthly_discount_bps: i.monthlyDiscountBps,
      p_expected_updated_at: i.expectedUpdatedAt ?? null,
    }),
  );
  return stamp(
    await rpc(db, "listing_save_booking_mode", {
      target: id,
      p_booking_mode: i.bookingMode,
      p_expected_updated_at: saved.updatedAt || i.expectedUpdatedAt || null,
    }),
  );
}

export async function saveAvailability(db: SupabaseClient, id: string, i: AvailabilityInput) {
  return stamp(
    await rpc(db, "listing_save_availability", {
      target: id,
      p_ranges: i.ranges,
      p_expected_updated_at: i.expectedUpdatedAt ?? null,
      p_opens_on: i.opensOn,
      p_closes_on: i.closesOn,
      p_notice_days: i.noticeDays,
      p_weekdays: i.weekdays,
    }),
  );
}

export async function saveHandoff(db: SupabaseClient, id: string, i: HandoffInput) {
  // Pickup hours first (presets or custom ranges); they move the update token the handoff save sends.
  const hours = await rpc(db, "listing_save_pickup_hours", {
    target: id,
    p_timezone: i.timezone,
    p_hours: i.presets ? null : (i.customHours ?? []),
    p_presets: i.presets,
    p_capacity: i.capacity,
    p_expected_updated_at: i.expectedUpdatedAt ?? null,
  });
  const delivery = i.deliveryEnabled;
  const saved = stamp(
    await rpc(db, "listing_save_handoff", {
      target: id,
      p_area: i.area,
      p_pickup_area: i.pickupArea,
      p_zip: i.zip,
      p_delivery_enabled: delivery,
      p_delivery_fee_cents: delivery ? i.deliveryFeeCents : null,
      p_delivery_radius_miles: delivery ? i.radiusMiles : null,
      // Delivery follows the pickup hours' days; its 2-hour windows are cut from the same times.
      p_delivery_days: delivery ? deliveryDays(hours) : null,
      p_delivery_start: delivery ? deliveryBound(hours, "open") : null,
      p_delivery_end: delivery ? deliveryBound(hours, "close") : null,
      p_slot_capacity: delivery ? i.capacity : null,
      p_installation_offered: delivery && i.installationOffered,
      p_installation_fee_cents: delivery && i.installationOffered ? i.installationFeeCents : null,
      p_turnaround_days: i.turnaroundDays,
      p_expected_updated_at: String(hours?.updatedAt ?? i.expectedUpdatedAt ?? "") || null,
    }),
  );
  // The exact pickup address (private) is saved after the handoff and does not move the update token.
  if (i.street) {
    await rpc(db, "listing_save_pickup_address", {
      target: id,
      p_street: i.street,
      p_unit: i.unit ?? null,
      p_city: i.city ?? "",
      p_region: (i.state ?? "").toUpperCase(),
      p_zip: i.zip,
      p_place_id: i.placeId || null,
    });
  }
  return saved;
}

type SavedHour = { weekday: number; open: string; close: string };
const savedHours = (hours: Record<string, unknown> | null): SavedHour[] =>
  Array.isArray(hours?.hours) ? (hours.hours as SavedHour[]) : [];
const deliveryDays = (hours: Record<string, unknown> | null) =>
  [...new Set(savedHours(hours).map((h) => h.weekday))].sort();
/** Earliest opening / latest closing across the saved pickup hours ("HH:MM:00" for a time column). */
function deliveryBound(hours: Record<string, unknown> | null, which: "open" | "close"): string | null {
  const all = savedHours(hours).map((h) => h[which]).sort();
  const v = which === "open" ? all[0] : all[all.length - 1];
  return v ? time(v) : null;
}

/** Opens (or stops) bidding on a live listing; the database checks dates, floor and cap. */
export async function saveBidding(db: SupabaseClient, id: string, i: BiddingInput) {
  const data = await rpc(db, "listing_save_bidding", {
    target: id,
    p_enabled: i.enabled,
    p_start_date: i.enabled ? (i.startDate ?? null) : null,
    p_end_date: i.enabled ? (i.endDate ?? null) : null,
    p_quantity: i.enabled ? (i.quantity ?? null) : null,
    p_min_bid_cents: i.enabled ? (i.minBidCents ?? null) : null,
    p_expected_updated_at: i.expectedUpdatedAt ?? null,
  });
  return { ...stamp(data), biddingEnabled: Boolean(data?.biddingEnabled) };
}

/** Closed → published again for a window of the same length starting today. */
export async function reopenListing(db: SupabaseClient, id: string) {
  const data = await rpc(db, "listing_reopen", { target: id });
  return {
    status: String(data?.status ?? ""),
    opensOn: String(data?.opensOn ?? ""),
    closesOn: String(data?.closesOn ?? ""),
  };
}

export const STEP_SAVERS = {
  basics: saveBasics,
  photos: savePhotos,
  pricing: savePricing,
  availability: saveAvailability,
  handoff: saveHandoff,
} satisfies Record<SaveStepId, unknown>;

export async function publishListing(db: SupabaseClient, id: string): Promise<PublishResult> {
  return PublishResultSchema.parse(await rpc(db, "listing_publish", { target: id }));
}

/** The owner's payout state (RLS lets owners read their own row). */
export async function getPayoutState(db: SupabaseClient, ownerId: string) {
  const { data } = await db
    .from("owner_payout_accounts")
    .select("details_submitted, payouts_enabled, requirements_due")
    .eq("owner_id", ownerId)
    .maybeSingle();
  const row = data as {
    details_submitted: boolean;
    payouts_enabled: boolean;
    requirements_due: unknown;
  } | null;
  return {
    started: Boolean(row),
    detailsSubmitted: row?.details_submitted ?? false,
    payoutsEnabled: row?.payouts_enabled ?? false,
    requirementsDue: Array.isArray(row?.requirements_due) ? (row.requirements_due as string[]) : [],
  };
}

export async function getWizardConfig(db: SupabaseClient, ownerId: string): Promise<WizardConfig> {
  const [catRes, appRes, payout] = await Promise.all([
    db.from("categories").select("id, name").eq("is_active", true).order("sort_order"),
    db.rpc("get_app_config"),
    getPayoutState(db, ownerId),
  ]);
  const appParsed = AppConfigSchema.safeParse(appRes.data);
  if (appRes.error || !appParsed.success) throw new OwnerListingError("failed");
  const { photos, pricing, window, handoff, bidding, bookingRequestHours } = appParsed.data.listing;
  return {
    ownerId,
    photos,
    pricing: {
      maxRentalDays: pricing.maxRentalDays,
      weeklyMinDays: pricing.weeklyDiscountMinDays,
      monthlyMinDays: pricing.monthlyDiscountMinDays,
      maxDiscountBps: pricing.maxDiscountBps,
      suggestedRateBps: pricing.suggestedRateBps,
      suggestedRateMinCents: pricing.suggestedRateMinCents,
      bookingRequestHours,
    },
    window,
    handoff: {
      presets: handoff.presets,
      pickupSlotMinutes: handoff.pickupSlotMinutes,
      deliverySlotMinutes: handoff.deliverySlotMinutes,
      defaultSlotCapacity: handoff.defaultSlotCapacity,
      maxSlotCapacity: handoff.maxSlotCapacity,
      maxTurnaroundDays: handoff.maxTurnaroundDays,
      maxDeliveryFeeCents: handoff.maxDeliveryFeeCents,
      defaultRadiusMiles: handoff.defaultDeliveryRadiusMiles,
      maxRadiusMiles: handoff.maxDeliveryRadiusMiles,
      maxInstallationFeeCents: handoff.maxInstallationFeeCents,
    },
    bidding,
    categories: ((catRes.data ?? []) as { id: string; name: string }[]).map((x) => ({
      id: x.id,
      name: x.name,
    })),
    payouts: { detailsSubmitted: payout.detailsSubmitted, payoutsEnabled: payout.payoutsEnabled },
  };
}

type Row = Record<string, unknown>;
const hhmm = (v: unknown) => (typeof v === "string" ? v.slice(0, 5) : null);

/** Loads the owner's listing for the wizard; null when it isn't theirs or doesn't exist. */
export async function loadWizard(
  db: SupabaseClient,
  ownerId: string,
  id: string,
): Promise<WizardData | null> {
  const { data: l } = await db
    .from("listings")
    .select(
      "id, owner_id, status, wizard_step, updated_at, review_note, title, description, category_id, item_value_cents, approx_area, timezone, opens_on, closes_on, notice_days, available_weekdays, turnaround_days, booking_mode",
    )
    .eq("id", id)
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (!l) return null;
  const listing = l as Row;
  const [photos, pricing, blocked, handoff, hours, locksRes, address] = await Promise.all([
    db.from("listing_photos").select("storage_path, position").eq("listing_id", id).order("position"),
    db
      .from("listing_pricing")
      .select("daily_rate_cents, quantity, weekly_discount_bps, monthly_discount_bps")
      .eq("listing_id", id)
      .maybeSingle(),
    db
      .from("listing_availability")
      .select("starts_on, ends_on")
      .eq("listing_id", id)
      .eq("kind", "blocked")
      .order("starts_on"),
    db.from("listing_handoff").select("*").eq("listing_id", id).maybeSingle(),
    db
      .from("listing_pickup_hours")
      .select("weekday, open_time, close_time, capacity")
      .eq("listing_id", id)
      .order("weekday")
      .order("open_time"),
    db.rpc("listing_edit_locks", { target: id }),
    db
      .from("listing_private_address")
      .select("street_address, unit, city, region, google_place_id")
      .eq("listing_id", id)
      .maybeSingle(),
  ]);
  const addr = address.data as Row | null;
  const paths = ((photos.data ?? []) as Row[]).map((p) => String(p.storage_path));
  const signed = paths.length
    ? await db.storage.from("listing-photos").createSignedUrls(
        paths.map((p) => `${p}/w320.webp`),
        3600,
      )
    : null;
  const urlFor = (i: number) => signed?.data?.[i]?.signedUrl ?? null;
  const h = handoff.data as Row | null;
  const p = pricing.data as Row | null;
  const opensOn = (listing.opens_on as string | null) ?? null;
  const closesOn = (listing.closes_on as string | null) ?? null;
  return {
    id,
    status: listing.status as WizardData["status"],
    wizardStep: Number(listing.wizard_step),
    updatedAt: String(listing.updated_at),
    reviewNote: (listing.review_note as string | null) ?? null,
    title: String(listing.title ?? ""),
    description: String(listing.description ?? ""),
    categoryId: (listing.category_id as string | null) ?? null,
    itemValueCents: Number(listing.item_value_cents ?? 0),
    bookingMode: listing.booking_mode === "request" ? "request" : "instant",
    photos: paths.map((path, i) => ({ path, url: urlFor(i) })),
    pricing: p
      ? {
          dailyRateCents: Number(p.daily_rate_cents),
          quantity: Number(p.quantity),
          weeklyDiscountBps: Number(p.weekly_discount_bps ?? 0),
          monthlyDiscountBps: Number(p.monthly_discount_bps ?? 0),
        }
      : null,
    window:
      opensOn && closesOn
        ? {
            opensOn,
            closesOn,
            noticeDays: Number(listing.notice_days ?? 0),
            weekdays: ((listing.available_weekdays as number[] | null) ?? []).map(Number),
          }
        : null,
    blocked: ((blocked.data ?? []) as Row[]).map((r) => ({
      startsOn: String(r.starts_on),
      endsOn: String(r.ends_on),
    })),
    timezone: (listing.timezone as string | null) ?? null,
    pickupHours: ((hours.data ?? []) as Row[]).map((r) => ({
      weekday: Number(r.weekday),
      open: hhmm(r.open_time) ?? "",
      close: hhmm(r.close_time) ?? "",
      capacity: Number(r.capacity),
    })),
    turnaroundDays: Number(listing.turnaround_days ?? 0),
    handoff: h
      ? {
          area: String(listing.approx_area ?? ""),
          pickupArea: String(h.pickup_area ?? ""),
          zip: String(h.pickup_zip ?? ""),
          street: String(addr?.street_address ?? ""),
          unit: String(addr?.unit ?? ""),
          city: String(addr?.city ?? ""),
          state: String(addr?.region ?? ""),
          placeId: String(addr?.google_place_id ?? ""),
          deliveryEnabled: Boolean(h.delivery_enabled),
          deliveryFeeCents: (h.delivery_fee_cents as number | null) ?? null,
          radiusMiles: h.delivery_radius_miles == null ? null : Number(h.delivery_radius_miles),
          capacity: (h.slot_capacity as number | null) ?? null,
          installationOffered: Boolean(h.installation_offered),
          installationFeeCents: (h.installation_fee_cents as number | null) ?? null,
        }
      : null,
    locks: ListingLocksSchema.parse(locksRes.data),
  };
}

/** The listing's bidding in one shape for the live screen and the bidding screen. */
export type OwnerBidding = {
  auctionId: string;
  phase: string;
  startDate: string;
  endDate: string;
  quantity: number;
  startingPriceCents: number;
  floorCents: number | null;
  capCents: number | null;
  bidCount: number;
  endsAt: string;
};

/** Today's date where the listing is (its own time zone), as YYYY-MM-DD. */
export function todayFor(timezone: string | null, now = new Date()): string {
  return calendarDateIn(timezone ?? runtimeTimeZone(), now);
}

/** The owner's scheduled or live auction on this listing, or null. Never throws. */
export async function loadOwnerBidding(db: SupabaseClient, id: string): Promise<OwnerBidding | null> {
  try {
    const { auctions } = await getListingAuctions(db, [id]);
    const current = auctions[0];
    if (!current || (current.phase !== "scheduled" && current.phase !== "live")) return null;
    const s = await getAuctionState(db, current.auctionId);
    if (!s) return null;
    return {
      auctionId: s.id,
      phase: s.phase,
      startDate: s.startDate,
      endDate: s.endDate,
      quantity: s.quantity,
      startingPriceCents: s.startingPriceCents,
      floorCents: s.floorCents ?? null,
      capCents: s.capCents ?? null,
      bidCount: s.bidCount,
      endsAt: s.endsAt,
    };
  } catch {
    return null;
  }
}

/** Drafts only. Returns the Storage objects the route must remove. */
export async function deleteDraft(db: SupabaseClient, id: string): Promise<{ objects: string[] }> {
  const data = await rpc(db, "listing_delete_draft", { target: id });
  return { objects: Array.isArray(data?.objects) ? (data.objects as string[]) : [] };
}

/** Refused with `has_upcoming_bookings` or `auction_open` (see `listing_lock_facts`). */
export async function archiveListing(db: SupabaseClient, id: string): Promise<{ status: string }> {
  const data = await rpc(db, "listing_archive", { target: id });
  return { status: String(data?.status ?? "archived") };
}

/** Owner pause / resume. Resuming needs payouts; payout pauses are lifted by the platform. */
export async function setListingPaused(
  db: SupabaseClient,
  id: string,
  paused: boolean,
): Promise<{ status: string }> {
  const data = await rpc(db, "listing_set_paused", { target: id, p_paused: paused });
  return { status: String(data?.status ?? "") };
}
