// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AppConfigSchema } from "@/lib/api/schemas/config";
import { QuoteInputsSchema } from "@/lib/quote/schema";

/**
 * Phase 12a listing rules v2 on the real migrations (PGlite): config keys, listing window,
 * booking rules (window, weekday, notice, same-day lead, turnaround), round-trip delivery,
 * pickup presets, payouts not needed to publish, bidding on live listings (floor, cap, Book now),
 * window jobs (reminder, close) and reopen.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const OTHER = "00000000-0000-4000-8000-00000000000c";
const PHOTO = "70000000-0000-4000-8000-000000000001";
const ZIP = "68132";
const AMOUNTS = {
  rentalCents: 500, discountCents: 0, serviceFeeCents: 50, deliveryCents: 0, installationCents: 0,
  protectionCents: 0, taxCents: 0, totalCents: 550, holdCents: 0,
};

let db: PGlite;
let snapshot: File | Blob;
let category: string;

beforeAll(async () => {
  const seed = new PGlite();
  await seed.exec(readFileSync(join(__dirname, "supabase-shim.sql"), "utf8"));
  for (const file of readdirSync(join(root, "migrations"))
    .filter((f) => !f.includes("_extension_"))
    .sort()) {
    await seed.exec(readFileSync(join(root, "migrations", file), "utf8"));
  }
  snapshot = await seed.dumpDataDir("none");
  await seed.close();
});

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${OWNER}', 'owner@example.com', now()), ('${RENTER}', 'renter@example.com', now()),
      ('${OTHER}', 'other@example.com', now());
    update public.profiles set first_name = 'Pat', last_name = 'Lee', city = 'Dundee',
      postal_code = '60118', accepted_terms_version = '2026-11';
    insert into public.zip_centroids (zip, lat, lng) values ('${ZIP}', 41.2565, -95.9345);
  `);
  category = (await db.query<{ id: string }>("select id from public.categories where slug = 'tools'")).rows[0]!.id;
});

afterEach(async () => {
  await db.close();
});

async function as(role: "superuser" | "service_role" | "authenticated", sub?: string) {
  if (role === "superuser") {
    await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
    return;
  }
  const claims = JSON.stringify(sub ? { role, sub } : { role });
  await db.exec(`reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`);
}

const PG_ARRAY_ARGS = new Set(["p_paths", "p_weekdays", "p_presets", "p_delivery_days"]);
const lit = (key: string, v: unknown) =>
  PG_ARRAY_ARGS.has(key) && Array.isArray(v)
    ? `{${v.map((x) => JSON.stringify(String(x))).join(",")}}`
    : v !== null && typeof v === "object"
      ? JSON.stringify(v)
      : v;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function rpc<T = any>(user: string, fn: string, args: Record<string, unknown> = {}): Promise<T> {
  if (user === "service") await as("service_role");
  else await as("authenticated", user);
  const keys = Object.keys(args);
  const q = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`;
  return (await db.query<{ r: T }>(q, keys.map((k) => lit(k, args[k])))).rows[0]!.r;
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: Error) => e.message.trim(),
  );

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function sql<T = any>(q: string, params: unknown[] = []) {
  await as("superuser");
  return (await db.query<T>(q, params)).rows;
}

/** The listing's local date n days from today. */
const day = async (id: string, n: number) =>
  (await sql<{ d: string }>("select (public.listing_today($1) + $2::int)::text as d", [id, n]))[0]!.d;

const isoDays = (ds: Date[]) => ds.map((d) => d.toISOString().slice(0, 10));

/** A published listing: $500 value, $5/day, 3 units, pickup + round-trip delivery ($20). */
async function published() {
  const { id } = await rpc<{ id: string }>(OWNER, "listing_draft_create");
  await rpc(OWNER, "listing_save_basics", {
    target: id, p_title: "Folding tables", p_description: "Six-foot tables", p_category_id: category,
    p_item_value_cents: 50_000,
  });
  await sql("insert into storage.objects (bucket_id, name) values ('listing-photos', $1)", [
    `${OWNER}/${id}/${PHOTO}/w640.webp`,
  ]);
  await rpc(OWNER, "listing_photos_commit", { target: id, p_paths: [`${OWNER}/${id}/${PHOTO}`] });
  await rpc(OWNER, "listing_save_pricing", { target: id, p_daily_rate_cents: 500, p_quantity: 3 });
  await rpc(OWNER, "listing_save_handoff", {
    target: id, p_area: "Dundee", p_pickup_area: "Near Memorial Park", p_zip: ZIP,
    p_delivery_enabled: true, p_delivery_fee_cents: 2000, p_delivery_days: [0, 1, 2, 3, 4, 5, 6],
    p_delivery_start: "09:00", p_delivery_end: "15:00",
  });
  expect((await rpc(OWNER, "listing_publish", { target: id })).status).toBe("published");
  return id;
}

async function book(target: string, start: string, end: string, o: Record<string, unknown> = {}) {
  await as("service_role");
  const args = {
    renter: RENTER, target, start_date: start, end_date: end, quantity: 1, handoff: "pickup",
    amounts: JSON.stringify(AMOUNTS), quote: JSON.stringify({ snapshot: true }), ...o,
  };
  const keys = Object.keys(args);
  return db.query(
    `select public.create_booking(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as r`,
    keys.map((k) => (args as Record<string, unknown>)[k]),
  );
}

async function requestListing() {
  await sql("update public.platform_config set pickup_window_minutes = 15");
  const id = await published();
  await rpc(OWNER, "listing_save_pickup_hours", {
    target: id,
    p_timezone: "America/Chicago",
    p_hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      open: "00:00",
      close: "23:45",
    })),
  });
  await rpc(OWNER, "listing_save_booking_mode", { target: id, p_booking_mode: "request" });
  return id;
}

async function requestBooking(target: string, dateOffset = 3, slotOffset = 0) {
  const start = await day(target, dateOffset);
  const end = await day(target, dateOffset + 1);
  const slots = await sql<{ slot_start: string }>(
    "select slot_start::text from public.listing_pickup_grid($1, $2::date) where slot_start > now() order by slot_start",
    [target, start],
  );
  const result = await book(target, start, end, { pickup_window: slots[slotOffset]!.slot_start });
  return {
    id: (result.rows[0]!.r as { id: string }).id,
    start,
    end,
  };
}

async function placeRequest(bookingId: string, paymentIntentId: string) {
  return rpc("service", "booking_request_place", {
    p_booking: bookingId,
    p_payment_intent: paymentIntentId,
    p_capture_before: null,
  });
}

it("allows a manual pickup address with a known ZIP but no city or state", async () => {
  const { id } = await rpc<{ id: string }>(OWNER, "listing_draft_create");
  await rpc(OWNER, "listing_save_pickup_address", {
    target: id, p_street: "456 Oak St", p_unit: null, p_city: "", p_region: "",
    p_zip: ZIP, p_place_id: null,
  });
  const [address] = await sql<{ city: string | null; region: string | null; postal_code: string }>(
    "select city, region, postal_code from public.listing_private_address where listing_id = $1", [id],
  );
  expect(address).toEqual({ city: null, region: null, postal_code: ZIP });
  expect(await code(rpc(OWNER, "listing_save_pickup_address", {
    target: id, p_street: "456 Oak St", p_unit: null, p_city: "", p_region: "",
    p_zip: "00000", p_place_id: null,
  }))).toContain("unknown_zip");
});

describe("config", () => {
  it("returns the configured request window without dropping existing config fields", async () => {
    const cfg = await rpc("service", "get_app_config");
    expect(cfg.listing.pricing.bookingRequestHours).toBe(12);
    await sql("update public.platform_config set booking_request_hours = 8");
    const changed = await rpc("service", "get_app_config");
    expect(changed.listing.pricing.bookingRequestHours).toBe(8);
    expect(() => AppConfigSchema.parse(changed)).not.toThrow();
  });

  it("returns every app config field, including environment and current feature flags", async () => {
    const cfg = await rpc("service", "get_app_config");
    expect(() => AppConfigSchema.parse(cfg)).not.toThrow();
    expect(cfg).toHaveProperty("environment");
    expect(cfg).toHaveProperty("featureFlags");
    expect(cfg.featureFlags).toHaveProperty("ai_listing_draft");
    expect(cfg.features).toHaveProperty("aiListingDraft");
  });

  it("exposes the listing keys in get_app_config with the documented defaults", async () => {
    const cfg = await rpc("service", "get_app_config");
    expect(cfg.listing.pricing).toMatchObject({
      weeklyDiscountMinDays: 7, monthlyDiscountMinDays: 30, maxDiscountBps: 9900, suggestedRateBps: 400,
      suggestedRateMinCents: 500,
    });
    expect(cfg.listing.window).toMatchObject({
      maxAdvanceDays: 180, maxOpenDays: 30, noticeOptions: [0, 1, 2], sameDayMinLeadMinutes: 120, closeReminderDays: 3,
    });
    expect(cfg.listing.handoff).toMatchObject({
      pickupSlotMinutes: 60, deliverySlotMinutes: 120, defaultSlotCapacity: 1, maxTurnaroundDays: 2,
    });
    expect(cfg.listing.handoff.presets.map((p: { id: string }) => p.id)).toEqual(["mornings", "afternoons", "evenings"]);
    expect(cfg.listing.bidding).toMatchObject({
      minStartDays: 2, floorBps: 7000, capBps: 13000, incrementCents: 100, closeBeforePickupHours: 24,
    });
  });
});

describe("listing window", () => {
  it("validates opening date, length, notice and weekdays; direct draft writes hit the same limits", async () => {
    const { id } = await rpc<{ id: string }>(OWNER, "listing_draft_create");
    const save = async (o: Record<string, unknown>) =>
      code(rpc(OWNER, "listing_save_availability", { target: id, ...o }));
    expect(await save({ p_opens_on: await day(id, 181) })).toBe("invalid_open_date");
    expect(await save({ p_opens_on: await day(id, -1) })).toBe("invalid_open_date");
    expect(await save({ p_opens_on: await day(id, 0), p_closes_on: await day(id, 30) })).toBe("invalid_window");
    expect(await save({ p_notice_days: 3 })).toBe("invalid_notice");
    expect(await save({ p_weekdays: [7] })).toBe("invalid_weekdays");
    const res = await rpc(OWNER, "listing_save_availability", {
      target: id, p_opens_on: await day(id, 180), p_closes_on: await day(id, 186), p_notice_days: 1, p_weekdays: [6, 0, 6],
    });
    expect(res).toMatchObject({ opensOn: await day(id, 180), closesOn: await day(id, 186), noticeDays: 1, weekdays: [0, 6] });
    // Owners can't write these columns directly; the trigger guards every other writer too.
    await as("authenticated", OWNER);
    await expect(db.query("update public.listings set notice_days = 0 where id = $1", [id])).rejects.toThrow(
      /permission denied/,
    );
    await expect(sql("update public.listings set closes_on = opens_on + 30 where id = $1", [id])).rejects.toThrow(
      /cannot exceed 30 days/,
    );
    await expect(sql("update public.listings set notice_days = 5 where id = $1", [id])).rejects.toThrow(
      /notice must be one of/,
    );
    await expect(sql("update public.listings set turnaround_days = 3 where id = $1", [id])).rejects.toThrow(
      /time between rentals/,
    );
  });
});

describe("booking rules", () => {
  it("exposes the listing's booking mode in detail and quote inputs", async () => {
    const id = await published();
    const start = await day(id, 3);
    const end = await day(id, 4);
    const read = async () => (await sql<{ detail: Record<string, unknown>; quote: Record<string, unknown> }>(
      "select public.get_listing_detail($1) as detail, public.get_quote_inputs($1, $2::date, $3::date) as quote",
      [id, start, end],
    ))[0]!;
    let result = await read();
    expect(result.detail.bookingMode).toBe("instant");
    expect(result.quote.bookingMode).toBe("instant");
    expect(() => QuoteInputsSchema.parse(result.quote)).not.toThrow();
    await sql("update public.listings set booking_mode = 'request' where id = $1", [id]);
    result = await read();
    expect(result.detail.bookingMode).toBe("request");
    expect(result.quote.bookingMode).toBe("request");
    expect(() => QuoteInputsSchema.parse(result.quote)).not.toThrow();
  });

  it("create_booking refuses dates outside the window, closed weekdays and short notice", async () => {
    const id = await published(); // window: today .. today + 29
    expect(await code(book(id, await day(id, 30), await day(id, 31)))).toBe("outside_window");
    expect(await code(book(id, await day(id, 25), await day(id, 31)))).toBe("outside_window");
    expect(await code(book(id, await day(id, 28), await day(id, 30)))).toBe("ok"); // return the day after
    await sql("update public.listings set notice_days = 2 where id = $1", [id]);
    expect(await code(book(id, await day(id, 1), await day(id, 2)))).toBe("notice_required");
    expect(await code(book(id, await day(id, 2), await day(id, 3)))).toBe("ok");
    const dow = (await sql<{ d: number }>("select extract(dow from $1::date)::int as d", [await day(id, 5)]))[0]!.d;
    await sql("update public.listings set available_weekdays = $2 where id = $1", [
      id, `{${[0, 1, 2, 3, 4, 5, 6].filter((d) => d !== dow).join(",")}}`,
    ]);
    expect(await code(book(id, await day(id, 5), await day(id, 6)))).toBe("closed_day");
    const noPickup = isoDays(await rpc("service", "listing_no_pickup_days", {
      target: id, p_from: await day(id, 0), p_to: await day(id, 6),
    }));
    expect(noPickup).toContain(await day(id, 5));
  });

  it("same-day pickups need the configured lead time", async () => {
    const id = await published();
    const today = await day(id, 0);
    const at = async (minutes: number) =>
      (await sql<{ r: string | null }>(
        "select public.listing_booking_rule_error($1, $2::date, $2::date + 1, now() + make_interval(mins => $3)) as r",
        [id, today, minutes],
      ))[0]!.r;
    expect(await at(30)).toBe("too_soon");
    expect(await at(121)).toBeNull();
  });

  it("turnaround days keep the units busy after each rental, on both sides", async () => {
    const id = await published();
    await sql("update public.listings set turnaround_days = 1 where id = $1", [id]);
    expect(await code(book(id, await day(id, 3), await day(id, 5), { quantity: 3 }))).toBe("ok"); // last day 4
    const units = async (s: number, e: number) =>
      (await sql<{ n: number }>("select public.listing_units_available($1, $2::date, $3::date) as n", [
        id, await day(id, s), await day(id, e),
      ]))[0]!.n;
    expect(await units(5, 6)).toBe(0);
    expect(await units(6, 7)).toBe(3);
    expect(await units(1, 3)).toBe(0); // last day 2 + 1 turnaround touches day 3
    expect(await units(1, 2)).toBe(3);
    const off = isoDays(await rpc("service", "listing_unavailable_days", {
      target: id, p_quantity: 1, p_from: await day(id, 0), p_to: await day(id, 40),
    }));
    expect(off).toEqual(expect.arrayContaining([await day(id, 2), await day(id, 5), await day(id, 30)]));
    expect(off).not.toContain(await day(id, 6));
  });

  it("quote inputs report the rule result, the discounts and the round-trip delivery fee", async () => {
    const id = await published();
    await rpc(OWNER, "listing_save_pricing", {
      target: id, p_daily_rate_cents: 500, p_quantity: 3, p_weekly_discount_bps: 1000, p_monthly_discount_bps: 1000,
    });

    const inputs = async (s: number, e: number) =>
      (await sql<{ r: Record<string, unknown> }>("select public.get_quote_inputs($1, $2::date, $3::date) as r", [
        id, await day(id, s), await day(id, e),
      ]))[0]!.r;
    expect(await inputs(3, 5)).toMatchObject({
      bookingRuleError: null, deliveryRoundTrip: true, tripFeeCents: 2000,
      discountTiers: [{ minDays: 7, percentOffBps: 1000 }],
    });
    expect((await inputs(40, 42)).bookingRuleError).toBe("outside_window");
    expect(
      await code(book(id, await day(id, 3), await day(id, 5), {
        handoff: "delivery", delivery_type: "drop_off", delivery_street: "1 Main St", delivery_postal_code: ZIP,
      })),
    ).toBe("round_trip_only");
  });

  it("quote inputs include every field consumed by the quote service", async () => {
    const id = await published();
    const [row] = await sql<{ r: Record<string, unknown> }>(
      "select public.get_quote_inputs($1, $2::date, $3::date) as r",
      [id, await day(id, 3), await day(id, 5)],
    );
    const result = row!.r;
    expect(Object.keys(result)).toEqual(expect.arrayContaining(Object.keys(QuoteInputsSchema.shape)));
    expect(Object.keys(result.config as object)).toEqual(
      expect.arrayContaining(Object.keys(QuoteInputsSchema.shape.config.shape)),
    );
    expect(QuoteInputsSchema.parse(result)).toMatchObject({
      bookingRuleError: null,
      deliveryRoundTrip: true,
    });
  });
});

describe("booking requests", () => {
  it("places a request and holds its dates and units through the reply deadline", async () => {
    const listingId = await requestListing();
    const booking = await requestBooking(listingId);
    expect(await placeRequest(booking.id, "pi_request_hold")).toMatchObject({ outcome: "request_placed" });
    expect(await sql<{ status: string; future: boolean }>(
      "select status::text, expires_at > now() as future from public.bookings where id = $1",
      [booking.id],
    )).toEqual([{ status: "requested", future: true }]);
    expect(await sql<{ held: boolean; units: number }>(
      `select public.booking_holds_stock(b.status, b.expires_at) as held,
              public.listing_units_available(b.listing_id, b.start_date, b.end_date) as units
         from public.bookings b where b.id = $1`,
      [booking.id],
    )).toEqual([{ held: true, units: 2 }]);
  });

  it("accepts once, records payment and confirms; repeated accepts are idempotent", async () => {
    const listingId = await requestListing();
    const { id } = await requestBooking(listingId);
    await placeRequest(id, "pi_request_accept");
    const first = await rpc(OWNER, "booking_request_accept_start", { p_booking: id });
    const concurrent = await rpc(OWNER, "booking_request_accept_start", { p_booking: id });
    expect(first).toMatchObject({ outcome: "capture", paymentIntentId: "pi_request_accept" });
    expect(concurrent).toMatchObject({ outcome: "capture", paymentIntentId: "pi_request_accept" });
    const args = { p_booking: id, p_payment_intent: "pi_request_accept", p_amount_cents: 550 };
    expect(await rpc("service", "booking_request_accept_complete", args)).toMatchObject({ outcome: "confirmed" });
    expect(await rpc("service", "booking_request_accept_complete", args)).toMatchObject({ outcome: "already_applied" });
    expect(await sql("select status::text from public.bookings where id = $1", [id])).toEqual([
      { status: "confirmed" },
    ]);
    expect(await sql("select status, payment_intent_id from public.booking_payments where booking_id = $1", [id]))
      .toEqual([{ status: "paid", payment_intent_id: "pi_request_accept" }]);
    expect(await sql("select count(*)::int as n from public.money_ledger where booking_id = $1 and kind = 'charge'", [id]))
      .toEqual([{ n: 1 }]);
    expect(await rpc(OWNER, "booking_request_accept_start", { p_booking: id }))
      .toMatchObject({ outcome: "already_accepted" });
  });

  it("decline and expiry release dates, while only the owner may reply", async () => {
    const listingId = await requestListing();
    const first = await requestBooking(listingId);
    await placeRequest(first.id, "pi_request_decline");
    expect(await code(rpc(OTHER, "booking_request_decline", { p_booking: first.id, p_reason: null })))
      .toContain("booking_not_found");
    expect(await rpc(OWNER, "booking_request_decline", { p_booking: first.id, p_reason: "Dates changed" }))
      .toMatchObject({ outcome: "declined" });
    expect(await sql("select status::text from public.bookings where id = $1", [first.id]))
      .toEqual([{ status: "declined" }]);

    const second = await requestBooking(listingId);
    await placeRequest(second.id, "pi_request_expire");
    await sql("update public.booking_requests set reply_by = now() - interval '1 second' where booking_id = $1", [
      second.id,
    ]);
    expect(await rpc("service", "expire_booking_requests", { p_booking: second.id, p_limit: 1 })).toBe(1);
    expect(await sql("select status::text from public.bookings where id = $1", [second.id]))
      .toEqual([{ status: "expired" }]);
    expect(await sql("select public.listing_units_available($1, $2::date, $3::date) as units", [
      listingId, second.start, second.end,
    ])).toEqual([{ units: 3 }]);
  });

  it("refuses a second pending request from the same renter for the same listing", async () => {
    const listingId = await requestListing();
    const first = await requestBooking(listingId);
    await placeRequest(first.id, "pi_request_unique");
    expect(await code(requestBooking(listingId, 3, 1))).toContain("request_already_pending");
  });

  it("rejects request dates whose configured reply deadline would be under an hour", async () => {
    const listingId = await requestListing();
    let soon: { date: string; end: string; slot: string } | null = null;
    for (let offset = 0; offset < 3 && !soon; offset += 1) {
      const date = await day(listingId, offset);
      const slots = await sql<{ slot_start: string }>(
        "select slot_start::text from public.listing_pickup_grid($1, $2::date) order by slot_start",
        [listingId, date],
      );
      const lower = Date.now() + 130 * 60_000;
      const upper = Date.now() + 175 * 60_000;
      const slot = slots.find(({ slot_start }) => {
        const time = Date.parse(slot_start);
        return time > lower && time < upper;
      });
      if (slot) soon = { date, end: await day(listingId, offset + 1), slot: slot.slot_start };
    }
    if (!soon) throw new Error("No 15-minute pickup slot found inside the too-soon test window.");
    expect(await code(book(listingId, soon.date, soon.end, { pickup_window: soon.slot })))
      .toContain("request_too_soon");
  });
});

describe("handoff", () => {
  it("pickup hours from presets on every open weekday, or custom ranges; capacity from config", async () => {
    const id = await published();
    await rpc(OWNER, "listing_save_availability", { target: id, p_weekdays: [1, 2] });
    const res = await rpc(OWNER, "listing_save_pickup_hours", {
      target: id, p_timezone: null, p_presets: ["evenings", "mornings"],
    });
    expect(res.hours).toEqual([
      { weekday: 1, open: "08:00", close: "12:00", capacity: 1 },
      { weekday: 1, open: "17:00", close: "21:00", capacity: 1 },
      { weekday: 2, open: "08:00", close: "12:00", capacity: 1 },
      { weekday: 2, open: "17:00", close: "21:00", capacity: 1 },
    ]);
    expect(
      await code(rpc(OWNER, "listing_save_pickup_hours", { target: id, p_timezone: null, p_presets: ["night"] })),
    ).toBe("invalid_preset");
    expect(
      await code(rpc(OWNER, "listing_save_pickup_hours", { target: id, p_timezone: null, p_presets: ["mornings"], p_capacity: 11 })),
    ).toBe("capacity_over_max");
    const custom = await rpc(OWNER, "listing_save_pickup_hours", {
      target: id, p_timezone: null,
      p_hours: [{ weekday: 3, open: "07:00", close: "09:00" }, { weekday: 3, open: "18:00", close: "20:00" }],
    });
    expect(custom.hours).toHaveLength(2);
  });

  it("delivery is one round-trip fee; the legacy one-way fee is cleared; setup needs delivery", async () => {
    const id = await published();
    expect(await sql("select delivery_fee_cents, trip_fee_cents from public.listing_handoff")).toEqual([
      { delivery_fee_cents: 2000, trip_fee_cents: null },
    ]);
    await sql("update public.listing_handoff set delivery_enabled = false where listing_id = $1", [id]);
    await expect(
      sql("update public.listing_handoff set installation_offered = true, installation_fee_cents = 500 where listing_id = $1", [id]),
    ).rejects.toThrow(/installation_needs_delivery/);
  });
});

describe("payouts", () => {
  it("only owners whose payouts were on and then turned off are paused", async () => {
    const id = await published(); // no payout account at all
    await sql(
      `insert into public.owner_payout_accounts (owner_id, stripe_account_id, details_submitted, payouts_enabled)
       values ($1, 'acct_1', true, true)`,
      [OWNER],
    );
    await sql("update public.owner_payout_accounts set payouts_enabled = false where owner_id = $1", [OWNER]);
    expect(await sql("select payouts_enabled_once from public.owner_payout_accounts")).toEqual([
      { payouts_enabled_once: true },
    ]);
    await rpc("service", "owner_payouts_changed", { p_owner: OWNER, p_enabled: false });
    expect(await sql("select status, paused_reason from public.listings where id = $1", [id])).toEqual([
      { status: "paused", paused_reason: "payouts_disabled" },
    ]);
    await rpc(OWNER, "listing_set_paused", { target: id, p_paused: true });
    expect(await code(rpc(OWNER, "listing_set_paused", { target: id, p_paused: false }))).toBe("connect_required");
  });
});

describe("bidding", () => {
  const terms = async (id: string, o: Record<string, unknown> = {}) => ({
    target: id, p_enabled: true, p_start_date: await day(id, 3), p_end_date: await day(id, 5), p_quantity: 1, ...o,
  });

  it("checks dates, the window and the owner's lowest bid; closes before the first pickup", async () => {
    const id = await published();
    const save = async (o: Record<string, unknown> = {}) => code(rpc(OWNER, "listing_save_bidding", await terms(id, o)));
    expect(await save({ p_start_date: await day(id, 1) })).toBe("too_soon");
    expect(await save({ p_end_date: await day(id, 31) })).toBe("outside_window");
    expect(await save({ p_min_bid_cents: 349 })).toBe("min_bid_out_of_range");
    expect(await save({ p_min_bid_cents: 651 })).toBe("min_bid_out_of_range");
    const res = await rpc(OWNER, "listing_save_bidding", await terms(id, { p_min_bid_cents: 400 }));
    expect(res).toMatchObject({ floorCents: 350, capCents: 650, minBidCents: 400 });
    const [a] = await sql<{ ok: boolean; floor_cents: number; cap_cents: number }>(
      `select a.ends_at = ((a.start_date + time '00:00') at time zone public.listing_tz(a.listing_id)) - interval '24 hours' as ok,
              a.floor_cents, a.cap_cents from public.auctions a`,
    );
    expect(a).toEqual({ ok: true, floor_cents: 350, cap_cents: 650 });
  });

  it("is not offered when the window closes too soon", async () => {
    const id = await published();
    await sql("update public.listings set closes_on = public.listing_today(id) + 1 where id = $1", [id]);
    expect(await code(rpc(OWNER, "listing_save_bidding", await terms(id)))).toBe("window_too_short");
  });

  it("per-day bids between floor and cap; Book now at the cap ends the auction and offers the dates", async () => {
    const id = await published();
    const { auction } = await rpc(OWNER, "listing_save_bidding", await terms(id));
    const bid = (who: string, cents: number) => code(rpc(who, "place_bid", { target: auction.id, p_amount_cents: cents }));
    expect(await bid(RENTER, 349)).toBe("below_floor");
    expect(await bid(RENTER, 651)).toBe("above_cap");
    expect(await bid(RENTER, 400)).toBe("ok");
    expect(await bid(OTHER, 450)).toBe("too_low"); // $1 step from 400 is 500
    expect(await bid(OTHER, 650)).toBe("ok"); // Book now
    expect(await sql("select status::text, ends_at <= now() as ended from public.auctions")).toEqual([
      { status: "offered", ended: true },
    ]);
    expect(await sql("select bidder_id, daily_rate_cents from public.auction_offers")).toEqual([
      { bidder_id: OTHER, daily_rate_cents: 650 },
    ]);
    expect(await bid(RENTER, 650)).toBe("ended");
  });

  it("auction bookings are pickup only", async () => {
    const id = await published();
    expect(
      await code(book(id, await day(id, 3), await day(id, 5), {
        handoff: "delivery", quote: JSON.stringify({ auction: { id: "x" } }),
      })),
    ).toBe("pickup_only");
  });
});

describe("window jobs and reopen", () => {
  it("reminds once before closing, closes after the window and reopens for the same length", async () => {
    const id = await published();
    await sql("update public.listings set closes_on = public.listing_today(id) + 2 where id = $1", [id]);
    expect(await rpc("service", "listing_window_jobs")).toEqual({ reminded: 1, closed: 0 });
    expect(await rpc("service", "listing_window_jobs")).toEqual({ reminded: 0, closed: 0 });
    expect(await sql("select type, payload ->> 'listingId' as listing from public.notifications")).toEqual([
      { type: "listing_closing", listing: id },
    ]);
    expect(await sql("select kind, recipient_id from public.notification_emails")).toEqual([
      { kind: "notification", recipient_id: OWNER },
    ]);

    await sql(
      "update public.listings set opens_on = public.listing_today(id) - 7, closes_on = public.listing_today(id) - 1 where id = $1",
      [id],
    );
    expect(await rpc("service", "listing_window_jobs")).toEqual({ reminded: 0, closed: 1 });
    expect(await sql("select status::text from public.listings")).toEqual([{ status: "closed" }]);
    expect(await code(rpc(OWNER, "listing_publish", { target: id }))).toBe("listing_closed");

    const res = await rpc(OWNER, "listing_reopen", { target: id });
    expect(res).toMatchObject({ status: "published", opensOn: await day(id, 0), closesOn: await day(id, 6) });
    expect(await sql("select close_reminder_at from public.listings")).toEqual([{ close_reminder_at: null }]);
    expect(await code(rpc(OWNER, "listing_reopen", { target: id }))).toBe("not_closed");
    expect(await code(rpc(OTHER, "listing_reopen", { target: id }))).toBe("listing_not_found");
  });
});

describe("renter and owner screens (12c)", () => {
  it("serves closed listings as unavailable to anyone, with the window; paused ones stay hidden", async () => {
    const id = await published();
    const detail = async () => {
      await db.exec("reset role; select set_config('request.jwt.claims', '{\"role\":\"anon\"}', false); set role anon;");
      return (await db.query<{ d: Record<string, unknown> | null }>("select public.get_listing_detail($1) as d", [id])).rows[0]!.d;
    };
    expect(await detail()).toMatchObject({ status: "published", opensOn: await day(id, 0), closesOn: await day(id, 29) });
    await sql("update public.listings set status = 'closed' where id = $1", [id]);
    expect(await detail()).toMatchObject({ status: "closed", title: "Folding tables" });
    await sql("update public.listings set status = 'paused' where id = $1", [id]);
    expect(await detail()).toBeNull();
    // The table itself is still not readable for closed listings.
    await sql("update public.listings set status = 'closed' where id = $1", [id]);
    await db.exec("reset role; select set_config('request.jwt.claims', '{\"role\":\"anon\"}', false); set role anon;");
    expect((await db.query("select id from public.listings where id = $1", [id])).rows).toEqual([]);
  });

  it("auction state reports the floor, the Book now price and the $1 step", async () => {
    const id = await published();
    const { auction } = await rpc(OWNER, "listing_save_bidding", {
      target: id, p_enabled: true, p_start_date: await day(id, 3), p_end_date: await day(id, 5), p_quantity: 1,
      p_min_bid_cents: 400,
    });
    let state = await rpc(RENTER, "get_auction_state", { target: auction.id });
    expect(state).toMatchObject({
      floorCents: 350, capCents: 650, maxBidCents: 650, minNextBidCents: 400, rules: { minIncrementCents: 100 },
    });
    await rpc(RENTER, "place_bid", { target: auction.id, p_amount_cents: 400 });
    state = await rpc(OTHER, "get_auction_state", { target: auction.id });
    expect(state).toMatchObject({ highestBidCents: 400, minNextBidCents: 500 });
    await rpc(OTHER, "place_bid", { target: auction.id, p_amount_cents: 600 });
    state = await rpc(RENTER, "get_auction_state", { target: auction.id });
    expect(state.minNextBidCents).toBe(650); // never above Book now
  });

  it("the owner summary counts closed listings; get_app_config has the winner payment window", async () => {
    const id = await published();
    await sql("update public.listings set status = 'closed' where id = $1", [id]);
    const summary = await rpc(OWNER, "dashboard_owner_summary");
    expect(summary.listingsByStatus).toMatchObject({ closed: 1, published: 0 });
    const cfg = await rpc("service", "get_app_config");
    expect(cfg.listing.bidding.paymentMinutes).toBe(60);
  });
});
