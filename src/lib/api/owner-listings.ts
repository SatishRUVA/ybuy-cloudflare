import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppConfigSchema } from "@/lib/api/schemas/config";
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
    if (this.code === "stale" || this.code.startsWith("locked_") || this.code === "connect_required")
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
  return stamp(
    await rpc(db, "listing_save_pricing", {
      target: id,
      p_daily_rate_cents: i.dailyRateCents,
      p_quantity: i.quantity,
      p_tiers: i.tiers,
      p_expected_updated_at: i.expectedUpdatedAt ?? null,
    }),
  );
}

export async function saveAvailability(db: SupabaseClient, id: string, i: AvailabilityInput) {
  return stamp(
    await rpc(db, "listing_save_availability", {
      target: id,
      p_ranges: i.ranges,
      p_expected_updated_at: i.expectedUpdatedAt ?? null,
    }),
  );
}

export async function saveHandoff(db: SupabaseClient, id: string, i: HandoffInput) {
  const delivery = i.deliveryEnabled;
  const saved = stamp(
    await rpc(db, "listing_save_handoff", {
      target: id,
      p_area: i.area,
      p_pickup_area: i.pickupArea,
      p_zip: i.zip,
      p_delivery_enabled: delivery,
      p_trip_fee_cents: delivery ? i.tripFeeCents : null,
      p_round_trip_discount_bps: delivery ? i.roundTripDiscountBps : null,
      p_delivery_radius_miles: delivery ? i.radiusMiles : null,
      p_delivery_days: delivery ? i.days : null,
      p_delivery_start: delivery ? time(i.start) : null,
      p_delivery_end: delivery ? time(i.end) : null,
      p_slot_capacity: delivery ? i.capacity : null,
      p_installation_offered: delivery && i.installationOffered,
      p_installation_fee_cents: delivery && i.installationOffered ? i.installationFeeCents : null,
      p_expected_updated_at: i.expectedUpdatedAt ?? null,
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

export async function saveBidding(db: SupabaseClient, id: string, i: BiddingInput) {
  return stamp(
    await rpc(db, "listing_save_bidding", {
      target: id,
      p_enabled: i.enabled,
      p_start_date: i.startDate,
      p_end_date: i.endDate,
      p_quantity: i.quantity,
      p_starting_price_cents: i.startingPriceCents,
      p_starts_at: i.startsAt,
      p_ends_at: i.endsAt,
      p_pickup_cutoff: i.pickupCutoff,
      p_expected_updated_at: i.expectedUpdatedAt ?? null,
    }),
  );
}

export const STEP_SAVERS = {
  basics: saveBasics,
  photos: savePhotos,
  pricing: savePricing,
  availability: saveAvailability,
  handoff: saveHandoff,
  bidding: saveBidding,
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
  const [cfgRes, catRes, tierRes, appRes, payout] = await Promise.all([
    db.from("platform_config").select("*").limit(1).single(),
    db.from("categories").select("id, name").eq("is_active", true).order("sort_order"),
    db
      .from("listing_value_tiers")
      .select("label, min_value_cents, max_value_cents, outcome")
      .order("min_value_cents"),
    db.rpc("get_app_config"),
    getPayoutState(db, ownerId),
  ]);
  if (cfgRes.error || !cfgRes.data) throw new OwnerListingError("failed");
  const appParsed = AppConfigSchema.safeParse(appRes.data);
  if (appRes.error || !appParsed.success) throw new OwnerListingError("failed");
  const app = appParsed.data;
  const c = cfgRes.data as Record<string, number>;
  const flags = cfgRes.data as Record<string, unknown>;
  type TierRow = {
    label: string;
    min_value_cents: number;
    max_value_cents: number | null;
    outcome: "publish" | "review" | "reject";
  };
  return {
    ownerId,
    photos: {
      min: c.min_listing_photos!,
      max: c.max_listing_photos!,
      maxBytes: c.max_photo_bytes!,
      minEdgePx: app.listing.photos.minEdgePx,
      acceptedTypes: app.listing.photos.acceptedTypes,
    },
    maxRentalDays: c.max_rental_days!,
    maxDiscountTiers: c.max_discount_tiers!,
    maxDiscountBps: c.max_discount_bps!,
    maxBlockedRanges: c.max_blocked_ranges!,
    maxDeliveryFeeCents: c.max_delivery_fee_cents!,
    defaultRadiusMiles: Number(c.default_delivery_radius_miles),
    maxRadiusMiles: Number(c.max_delivery_radius_miles),
    slotMinutes: c.delivery_slot_minutes!,
    defaultSlotCapacity: c.default_slot_capacity!,
    maxSlotCapacity: c.max_slot_capacity!,
    maxInstallationFeeCents: c.max_installation_fee_cents!,
    auctionMinMinutes: c.auction_min_duration_minutes!,
    auctionMaxMinutes: c.auction_max_duration_minutes!,
    auctionCutoffGapMinutes: c.auction_min_end_before_cutoff_minutes!,
    categories: ((catRes.data ?? []) as { id: string; name: string }[]).map((x) => ({
      id: x.id,
      name: x.name,
    })),
    valueTiers: ((tierRes.data ?? []) as TierRow[]).map((t) => ({
      label: t.label,
      minValueCents: t.min_value_cents,
      maxValueCents: t.max_value_cents,
      outcome: t.outcome,
    })),
    auctionBounds: {
      floorBps: flags.auction_floor_enabled === true ? Number(c.auction_floor_bps) : null,
      capBps: flags.auction_cap_enabled === true ? Number(c.auction_cap_bps) : null,
    },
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
      "id, owner_id, status, wizard_step, updated_at, review_note, bidding_enabled, title, description, category_id, item_value_cents, approx_area",
    )
    .eq("id", id)
    .eq("owner_id", ownerId)
    .maybeSingle();
  if (!l) return null;
  const listing = l as Row;
  const [photos, pricing, tiers, blocked, handoff, auction, locksRes, address] = await Promise.all([
    db.from("listing_photos").select("storage_path, position").eq("listing_id", id).order("position"),
    db.from("listing_pricing").select("daily_rate_cents, quantity").eq("listing_id", id).maybeSingle(),
    db.from("listing_discount_tiers").select("min_days, percent_off_bps").eq("listing_id", id).order("min_days"),
    db
      .from("listing_availability")
      .select("starts_on, ends_on")
      .eq("listing_id", id)
      .eq("kind", "blocked")
      .order("starts_on"),
    db.from("listing_handoff").select("*").eq("listing_id", id).maybeSingle(),
    db.from("listing_auction_drafts").select("*").eq("listing_id", id).maybeSingle(),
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
  const a = auction.data as Row | null;
  const p = pricing.data as Row | null;
  return {
    id,
    status: listing.status as WizardData["status"],
    wizardStep: Number(listing.wizard_step),
    updatedAt: String(listing.updated_at),
    reviewNote: (listing.review_note as string | null) ?? null,
    biddingEnabled: Boolean(listing.bidding_enabled),
    title: String(listing.title ?? ""),
    description: String(listing.description ?? ""),
    categoryId: (listing.category_id as string | null) ?? null,
    itemValueCents: Number(listing.item_value_cents ?? 0),
    photos: paths.map((path, i) => ({ path, url: urlFor(i) })),
    pricing: p
      ? {
          dailyRateCents: Number(p.daily_rate_cents),
          quantity: Number(p.quantity),
          tiers: ((tiers.data ?? []) as Row[]).map((t) => ({
            minDays: Number(t.min_days),
            percentOffBps: Number(t.percent_off_bps),
          })),
        }
      : null,
    blocked: ((blocked.data ?? []) as Row[]).map((r) => ({
      startsOn: String(r.starts_on),
      endsOn: String(r.ends_on),
    })),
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
          tripFeeCents: (h.trip_fee_cents as number | null) ?? null,
          roundTripDiscountBps: (h.round_trip_discount_bps as number | null) ?? null,
          radiusMiles: h.delivery_radius_miles == null ? null : Number(h.delivery_radius_miles),
          days: (h.delivery_days as number[] | null) ?? [],
          start: hhmm(h.delivery_start),
          end: hhmm(h.delivery_end),
          capacity: (h.slot_capacity as number | null) ?? null,
          installationOffered: Boolean(h.installation_offered),
          installationFeeCents: (h.installation_fee_cents as number | null) ?? null,
        }
      : null,
    auction: a
      ? {
          startDate: String(a.start_date),
          endDate: String(a.end_date),
          quantity: Number(a.quantity),
          startingPriceCents: Number(a.starting_price_cents),
          startsAt: (a.starts_at as string | null) ?? null,
          endsAt: String(a.ends_at),
          pickupCutoff: String(a.pickup_cutoff),
        }
      : null,
    locks: ListingLocksSchema.parse(locksRes.data),
  };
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
