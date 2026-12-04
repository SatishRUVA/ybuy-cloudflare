// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Phase 6a owner wizard RPCs on the real migrations (PGlite): ownership, value tiers, pricing and
 * handoff caps, blocked-range merge, generated delivery windows, auction terms, Connect gate,
 * edit locks (bookings, bids), delete/archive, permission narrowing, platform review.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const OTHER = "00000000-0000-4000-8000-00000000000c";
const PHOTO = "70000000-0000-4000-8000-000000000001";
const ZIP = "68132";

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
  await payouts(true);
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

const PG_ARRAY_ARGS = new Set(["p_paths", "p_delivery_days"]);
const lit = (key: string, v: unknown) =>
  PG_ARRAY_ARGS.has(key) && Array.isArray(v)
    ? `{${v.map((x) => JSON.stringify(String(x))).join(",")}}`
    : v !== null && typeof v === "object"
      ? JSON.stringify(v)
      : v;

/** Calls public.<fn> with named arguments as a user (or the service role). */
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

async function payouts(enabled: boolean, owner = OWNER) {
  await sql(
    `insert into public.owner_payout_accounts (owner_id, stripe_account_id, details_submitted, payouts_enabled)
     values ($1, $3, $2, $2)
     on conflict (owner_id) do update set details_submitted = $2, payouts_enabled = $2`,
    [owner, enabled, `acct_${owner.replaceAll("-", "")}`],
  );
}

const basics = (id: string, value = 50_000) => ({
  target: id,
  p_title: "Folding tables",
  p_description: "Six-foot tables",
  p_category_id: category,
  p_item_value_cents: value,
});
const handoff = (id: string, o: Record<string, unknown> = {}) => ({
  target: id,
  p_area: "Dundee",
  p_pickup_area: "Near Memorial Park",
  p_zip: ZIP,
  ...o,
});
const delivery = (o: Record<string, unknown> = {}) => ({
  p_delivery_enabled: true,
  p_delivery_fee_cents: 1500,
  p_delivery_radius_miles: 10,
  p_delivery_days: [0, 1, 2, 3, 4, 5, 6],
  p_delivery_start: "09:00",
  p_delivery_end: "15:00",
  ...o,
});

/** A complete draft owned by OWNER (basics, one photo, pricing, pickup handoff). */
async function draft(value = 50_000) {
  const { id } = await rpc<{ id: string }>(OWNER, "listing_draft_create");
  await rpc(OWNER, "listing_save_basics", basics(id, value));
  await sql("insert into storage.objects (bucket_id, name) values ('listing-photos', $1)", [
    `${OWNER}/${id}/${PHOTO}/w640.webp`,
  ]);
  await rpc(OWNER, "listing_photos_commit", { target: id, p_paths: [`${OWNER}/${id}/${PHOTO}`] });
  await rpc(OWNER, "listing_save_pricing", { target: id, p_daily_rate_cents: 500, p_quantity: 3 });
  await rpc(OWNER, "listing_save_handoff", handoff(id));
  return id;
}

async function published(value = 50_000) {
  const id = await draft(value);
  expect((await rpc(OWNER, "listing_publish", { target: id })).status).toBe("published");
  return id;
}

async function booking(
  listing: string,
  o: { start?: string; end?: string; qty?: number; delivery?: boolean; installation?: boolean } = {},
) {
  const [b] = await sql<{ id: string }>(
    `insert into public.bookings (renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff,
       status, rental_cents, service_fee_cents, tax_cents, total_cents, hold_cents, quote, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, 'pending_payment', 1000, 0, 0, 1000, 0, '{}', now() + interval '1 hour')
     returning id`,
    [RENTER, listing, OWNER, o.start ?? "2099-03-10", o.end ?? "2099-03-12", o.qty ?? 2, o.delivery ? "delivery" : "pickup"],
  );
  if (o.delivery) {
    await sql(
      `insert into public.booking_extras (booking_id, delivery_type, delivery_street, delivery_postal_code, installation)
       values ($1, 'drop_off', '1 Main St', '68132', $2)`,
      [b!.id, o.installation ?? false],
    );
  }
  return b!.id;
}

/** The listing's local date n days from today. */
const day = async (id: string, n: number) =>
  (await sql<{ d: string }>("select (public.listing_today($1) + $2::int)::text as d", [id, n]))[0]!.d;
/** Bidding on days 3..5 of the listing window (daily rate 500: floor 350, cap 650). */
const bidding = async (id: string, o: Record<string, unknown> = {}) => ({
  target: id,
  p_enabled: true,
  p_start_date: await day(id, 3),
  p_end_date: await day(id, 5),
  p_quantity: 1,
  ...o,
});

describe("ownership", () => {
  it("every owner RPC refuses a listing the caller doesn't own", async () => {
    const id = await draft();
    const calls: [string, Record<string, unknown>][] = [
      ["listing_save_basics", basics(id)],
      ["listing_photos_commit", { target: id, p_paths: [] }],
      ["listing_save_pricing", { target: id, p_daily_rate_cents: 1, p_quantity: 1 }],
      ["listing_save_availability", { target: id, p_ranges: [] }],
      ["listing_save_handoff", handoff(id)],
      ["listing_save_bidding", { target: id, p_enabled: false }],
      ["listing_publish", { target: id }],
      ["listing_set_paused", { target: id, p_paused: true }],
      ["listing_edit_locks", { target: id }],
      ["listing_delete_draft", { target: id }],
      ["listing_archive", { target: id }],
    ];
    for (const [fn, args] of calls) {
      expect([fn, await code(rpc(OTHER, fn, args))]).toEqual([fn, "listing_not_found"]);
    }
  });

  it("refuses a stale save from a second tab", async () => {
    const { id, updatedAt } = await rpc<{ id: string; updatedAt: string }>(OWNER, "listing_draft_create");
    const first = await rpc(OWNER, "listing_save_basics", { ...basics(id), p_expected_updated_at: updatedAt });
    expect(first.updatedAt).not.toBe(updatedAt);
    expect(await code(rpc(OWNER, "listing_save_basics", { ...basics(id), p_expected_updated_at: updatedAt }))).toBe(
      "stale",
    );
    await rpc(OWNER, "listing_save_basics", { ...basics(id), p_expected_updated_at: first.updatedAt });
  });
});

describe("basics and value tiers", () => {
  it.each([
    [100_000, "publish"],
    [100_001, "review"],
    [500_000, "review"],
  ])("%i cents -> %s", async (value, outcome) => {
    const { id } = await rpc(OWNER, "listing_draft_create");
    expect((await rpc(OWNER, "listing_save_basics", basics(id, value))).outcome).toBe(outcome);
  });

  it("refuses $5,000.01 and validates title, category and value", async () => {
    const { id } = await rpc(OWNER, "listing_draft_create");
    expect(await code(rpc(OWNER, "listing_save_basics", basics(id, 500_001)))).toBe("value_too_high");
    expect(await code(rpc(OWNER, "listing_save_basics", { ...basics(id), p_title: "ab" }))).toBe("invalid_title");
    expect(await code(rpc(OWNER, "listing_save_basics", { ...basics(id), p_item_value_cents: 99 }))).toBe(
      "invalid_value",
    );
    await sql("update public.categories set is_active = false where id = $1", [category]);
    expect(await code(rpc(OWNER, "listing_save_basics", basics(id)))).toBe("invalid_category");
  });

  it("publishing a review-tier value goes to pending_review; an up-tier on a published listing re-tiers", async () => {
    const review = await draft(200_000);
    expect((await rpc(OWNER, "listing_publish", { target: review })).status).toBe("pending_review");
    const live = await published(100_000);
    expect((await rpc(OWNER, "listing_save_basics", basics(live, 100_001))).status).toBe("pending_review");
  });
});

describe("photos", () => {
  it("commits keys in order, refuses foreign or missing keys and reports orphans", async () => {
    const { id } = await rpc(OWNER, "listing_draft_create");
    const key = (n: number) => `${OWNER}/${id}/70000000-0000-4000-8000-00000000000${n}`;
    for (const n of [1, 2, 3]) {
      await sql("insert into storage.objects (bucket_id, name) values ('listing-photos', $1)", [`${key(n)}/w640.webp`]);
    }
    const res = await rpc(OWNER, "listing_photos_commit", { target: id, p_paths: [key(2), key(1)] });
    expect(res.photos).toEqual([key(2), key(1)]);
    expect(res.orphans).toEqual([`${key(3)}/w640.webp`]);
    expect(await sql("select storage_path, position from public.listing_photos order by position")).toEqual([
      { storage_path: key(2), position: 0 },
      { storage_path: key(1), position: 1 },
    ]);
    const foreign = `${OTHER}/${id}/70000000-0000-4000-8000-000000000001`;
    expect(await code(rpc(OWNER, "listing_photos_commit", { target: id, p_paths: [foreign] }))).toBe(
      "invalid_photo_path",
    );
    expect(await code(rpc(OWNER, "listing_photos_commit", { target: id, p_paths: [key(9)] }))).toBe("photo_missing");
    expect(
      await code(rpc(OWNER, "listing_photos_commit", { target: id, p_paths: [1, 2, 3, 4, 5].map(key) })),
    ).toBe("too_many_photos");
  });
});

describe("pricing", () => {
  const save = (id: string, weekly: number, monthly: number) =>
    rpc(OWNER, "listing_save_pricing", {
      target: id,
      p_daily_rate_cents: 500,
      p_quantity: 2,
      p_weekly_discount_bps: weekly,
      p_monthly_discount_bps: monthly,
    });

  it("weekly and monthly discounts: each up to 99%, monthly at least weekly; tiers are not written", async () => {
    const { id } = await rpc(OWNER, "listing_draft_create");
    await rpc(OWNER, "listing_save_basics", basics(id, 50_000));
    const res = await save(id, 1000, 2500);
    expect(res.suggestedDailyCents).toBe(2000); // 4% of $500
    expect(await sql("select weekly_discount_bps, monthly_discount_bps from public.listing_pricing")).toEqual([
      { weekly_discount_bps: 1000, monthly_discount_bps: 2500 },
    ]);
    expect(await sql("select count(*)::int as n from public.listing_discount_tiers")).toEqual([{ n: 0 }]);
    expect(await code(save(id, 0, 9901))).toBe("discount_over_max");
    expect(await code(save(id, 0, 5001))).toBe("ok");
    expect(await code(save(id, 2000, 1000))).toBe("monthly_below_weekly");
    expect(await code(save(id, -1, 0))).toBe("invalid_discount");
    expect(await code(save(id, 5000, 5000))).toBe("ok");
    // Direct draft writes hit the same rules.
    await as("authenticated", OWNER);
    await expect(
      db.query("update public.listing_pricing set monthly_discount_bps = 10000 where listing_id = $1", [id]),
    ).rejects.toThrow(/discount cannot exceed/);
    await expect(
      db.query("update public.listing_pricing set weekly_discount_bps = 100, monthly_discount_bps = 0 where listing_id = $1", [id]),
    ).rejects.toThrow(/listing_pricing_monthly_ge_weekly/);
    expect(
      await code(rpc(OWNER, "listing_save_pricing", { target: id, p_daily_rate_cents: 0, p_quantity: 1 })),
    ).toBe("invalid_rate");
    expect(
      await code(rpc(OWNER, "listing_save_pricing", { target: id, p_daily_rate_cents: 1, p_quantity: 1000 })),
    ).toBe("invalid_quantity");
  });
});

describe("availability", () => {
  it("merges overlapping and adjacent blocked ranges and refuses past or inverted ones", async () => {
    const { id } = await rpc(OWNER, "listing_draft_create");
    const res = await rpc(OWNER, "listing_save_availability", {
      target: id,
      p_ranges: [
        { startsOn: "2099-03-10", endsOn: "2099-03-12" },
        { startsOn: "2099-03-20", endsOn: "2099-03-21" },
        { startsOn: "2099-03-13", endsOn: "2099-03-15" },
        { startsOn: "2099-03-11", endsOn: "2099-03-14" },
      ],
    });
    expect(res.ranges).toEqual([
      { startsOn: "2099-03-10", endsOn: "2099-03-15" },
      { startsOn: "2099-03-20", endsOn: "2099-03-21" },
    ]);
    expect(await sql("select count(*)::int as n from public.listing_availability")).toEqual([{ n: 2 }]);
    const one = (r: object) => code(rpc(OWNER, "listing_save_availability", { target: id, p_ranges: [r] }));
    expect(await one({ startsOn: "2020-01-01", endsOn: "2020-01-02" })).toBe("range_in_past");
    expect(await one({ startsOn: "2099-01-05", endsOn: "2099-01-01" })).toBe("invalid_range");
  });
});

describe("handoff", () => {
  it("enforces fee, radius, capacity, hours and installation caps from config", async () => {
    const { id } = await rpc(OWNER, "listing_draft_create");
    const save = (o: Record<string, unknown>) => code(rpc(OWNER, "listing_save_handoff", handoff(id, delivery(o))));
    expect(await save({ p_delivery_fee_cents: 2501 })).toBe("fee_over_max");
    expect(await save({ p_delivery_radius_miles: 25.5 })).toBe("radius_over_max");
    expect(await save({ p_slot_capacity: 11 })).toBe("capacity_over_max");
    expect(await save({ p_delivery_end: "10:00" })).toBe("invalid_delivery_hours");
    expect(await save({ p_delivery_days: [] })).toBe("invalid_delivery_days");
    expect(await save({ p_installation_offered: true, p_installation_fee_cents: 10_001 })).toBe(
      "installation_fee_over_max",
    );
    expect(
      await code(
        rpc(OWNER, "listing_save_handoff", handoff(id, { p_installation_offered: true, p_installation_fee_cents: 500 })),
      ),
    ).toBe("installation_requires_delivery");
    expect(await code(rpc(OWNER, "listing_save_handoff", handoff(id, { p_zip: "99999" })))).toBe("unknown_zip");
    expect(
      await save({ p_delivery_fee_cents: 2500, p_delivery_radius_miles: 25, p_slot_capacity: 10, p_installation_offered: true, p_installation_fee_cents: 10_000 }),
    ).toBe("ok");
    expect(
      await sql("select approx_area, approx_lat, approx_lng from public.listings where id = $1", [id]),
    ).toEqual([{ approx_area: "Dundee", approx_lat: "41.26", approx_lng: "-95.93" }]);
  });

  it("keeps the ZIP location when the exact address has no coordinates", async () => {
    const id = await draft();
    await rpc(OWNER, "listing_save_pickup_address", {
      target: id,
      p_street: "1247 E Airport Fwy",
      p_unit: "",
      p_city: "Irving",
      p_region: "TX",
      p_zip: ZIP,
      p_place_id: "ChIJ_test",
    });
    expect(await sql("select approx_lat, approx_lng from public.listings where id = $1", [id])).toEqual([
      { approx_lat: "41.26", approx_lng: "-95.93" },
    ]);
    expect((await rpc(OWNER, "listing_publish", { target: id })).status).toBe("published");
  });

  it("generates 2-hour windows idempotently and keeps reserved windows when hours change", async () => {
    const id = await published();
    const res = await rpc(OWNER, "listing_save_handoff", handoff(id, delivery()));
    const horizon = (await sql<{ d: number }>("select delivery_horizon_days as d from public.platform_config"))[0]!.d;
    expect(res.deliverySlots).toBe((horizon + 1) * 3);
    const before = await sql<{ id: string }>("select id from public.delivery_slots order by id");
    await rpc(OWNER, "listing_save_handoff", handoff(id, delivery()));
    expect(await sql("select id from public.delivery_slots order by id")).toEqual(before);

    const b = await booking(id, { delivery: true });
    const [slot] = await sql<{ id: string }>(
      "select id from public.delivery_slots where window_start = '09:00' order by slot_date desc limit 1",
    );
    await sql("insert into public.delivery_slot_reservations (slot_id, booking_id, leg) values ($1, $2, 'drop_off')", [
      slot!.id,
      b,
    ]);
    await rpc(OWNER, "listing_save_handoff", handoff(id, delivery({ p_delivery_start: "12:00", p_delivery_end: "18:00" })));
    const nine = await sql<{ id: string }>("select id from public.delivery_slots where window_start = '09:00'");
    expect(nine).toEqual([{ id: slot!.id }]);
    expect(
      (await sql<{ n: number }>("select count(*)::int as n from public.delivery_slots where window_start = '12:00'"))[0]!.n,
    ).toBe(horizon + 1);
  });
});

describe("bidding (12a: live listings only, see listing-rules-v2.test.ts)", () => {
  it("is refused on a draft and keeps delivery on for other dates", async () => {
    const id = await draft();
    expect(await code(rpc(OWNER, "listing_save_bidding", await bidding(id)))).toBe("not_published");
    await rpc(OWNER, "listing_save_handoff", handoff(id, delivery()));
    expect((await rpc(OWNER, "listing_publish", { target: id })).status).toBe("published");
    const res = await rpc(OWNER, "listing_save_bidding", await bidding(id));
    expect(res.auction).toMatchObject({ phase: "live", startingPriceCents: 350 });
    expect(
      await sql("select l.bidding_enabled, h.delivery_enabled from public.listings l join public.listing_handoff h on h.listing_id = l.id"),
    ).toEqual([{ bidding_enabled: true, delivery_enabled: true }]);
  });
});

describe("publish", () => {
  it("does not need payouts; a draft without a window opens today for 30 days", async () => {
    await sql("delete from public.owner_payout_accounts");
    const id = await draft();
    expect(await rpc(OWNER, "listing_publish", { target: id })).toMatchObject({ status: "published", payoutsReady: false });
    expect(
      await sql("select closes_on - opens_on + 1 as days, opens_on = public.listing_today(id) as today from public.listings"),
    ).toEqual([{ days: 30, today: true }]);
  });

  it("reports missing sections", async () => {
    const { id } = await rpc(OWNER, "listing_draft_create");
    await as("authenticated", OWNER);
    const err = await db
      .query("select public.listing_publish($1)", [id])
      .then(() => null, (e: { message: string; detail?: string }) => e);
    expect(err?.message).toBe("incomplete");
    expect(JSON.parse(err!.detail!)).toEqual({ missing: ["basics", "photos", "pricing", "handoff"] });
  });
});

describe("edit locks", () => {
  it("upcoming bookings lock quantity below booked units, booked dates, delivery and item value", async () => {
    const id = await published();
    await rpc(OWNER, "listing_save_handoff", handoff(id, delivery({ p_installation_offered: true, p_installation_fee_cents: 500 })));
    await booking(id, { qty: 2, delivery: true, installation: true });
    const locks = await rpc(OWNER, "listing_edit_locks", { target: id });
    expect(locks).toMatchObject({
      upcomingBookings: 1,
      minQuantity: 2,
      itemValueLocked: true,
      deliveryLocked: true,
      installationLocked: true,
      lockedRanges: [{ startsOn: "2099-03-10", endsOn: "2099-03-11" }],
      archiveBlockedBy: "has_upcoming_bookings",
    });
    const price = (q: number) =>
      code(rpc(OWNER, "listing_save_pricing", { target: id, p_daily_rate_cents: 500, p_quantity: q }));
    expect(await price(1)).toBe("locked_quantity");
    expect(await price(2)).toBe("ok");
    expect(
      await code(
        rpc(OWNER, "listing_save_availability", { target: id, p_ranges: [{ startsOn: "2099-03-11", endsOn: "2099-03-11" }] }),
      ),
    ).toBe("locked_dates");
    expect(
      await code(
        rpc(OWNER, "listing_save_availability", { target: id, p_ranges: [{ startsOn: "2099-03-12", endsOn: "2099-03-13" }] }),
      ),
    ).toBe("ok");
    expect(await code(rpc(OWNER, "listing_save_handoff", handoff(id)))).toBe("locked_delivery");
    expect(
      await code(rpc(OWNER, "listing_save_handoff", handoff(id, delivery()))),
    ).toBe("locked_installation");
    expect(await code(rpc(OWNER, "listing_save_basics", basics(id, 60_000)))).toBe("locked_item_value");
    expect(await code(rpc(OWNER, "listing_archive", { target: id }))).toBe("has_upcoming_bookings");
  });

  it("new quotes use a new price while existing bookings keep their snapshot", async () => {
    const id = await published();
    const b = await booking(id);
    await rpc(OWNER, "listing_save_pricing", { target: id, p_daily_rate_cents: 900, p_quantity: 3 });
    const [q] = await sql<{ r: { dailyRateCents: number } }>(
      "select public.get_quote_inputs($1, '2099-04-01', '2099-04-03') as r",
      [id],
    );
    expect(q!.r.dailyRateCents).toBe(900);
    expect(await sql("select rental_cents from public.bookings where id = $1", [b])).toEqual([{ rental_cents: 1000 }]);
  });

  it("an auction with bids locks auction fields, quantity, its dates and archiving", async () => {
    const id = await published();
    const res = await rpc(OWNER, "listing_save_bidding", await bidding(id));
    expect(res.auction).toMatchObject({ phase: "live" });
    await rpc(RENTER, "place_bid", { target: res.auction.id, p_amount_cents: 400 });
    expect(await code(rpc(OWNER, "listing_save_bidding", await bidding(id)))).toBe("locked_auction");
    expect(
      await code(rpc(OWNER, "listing_save_pricing", { target: id, p_daily_rate_cents: 500, p_quantity: 2 })),
    ).toBe("locked_quantity");
    expect(
      await code(
        rpc(OWNER, "listing_save_availability", {
          target: id,
          p_ranges: [{ startsOn: await day(id, 3), endsOn: await day(id, 3) }],
        }),
      ),
    ).toBe("locked_dates");
    expect(await code(rpc(OWNER, "listing_archive", { target: id }))).toBe("auction_open");
  });
});

describe("delete and archive", () => {
  it("deletes drafts only and returns their Storage objects", async () => {
    const id = await draft();
    const res = await rpc(OWNER, "listing_delete_draft", { target: id });
    expect(res).toEqual({ deleted: true, objects: [`${OWNER}/${id}/${PHOTO}/w640.webp`] });
    expect(await sql("select id from public.listings where id = $1", [id])).toEqual([]);
    const live = await published();
    expect(await code(rpc(OWNER, "listing_delete_draft", { target: live }))).toBe("not_draft");
  });

  it("archives a listing without upcoming bookings; archived listings can't be edited", async () => {
    const id = await published();
    expect(await rpc(OWNER, "listing_archive", { target: id })).toEqual({ status: "archived" });
    expect(await code(rpc(OWNER, "listing_save_basics", basics(id)))).toBe("listing_archived");
  });
});

describe("permission narrowing", () => {
  it("owners can't update a published listing or its child rows directly", async () => {
    const id = await published();
    await as("authenticated", OWNER);
    expect((await db.query("update public.listings set title = 'Changed' where id = $1", [id])).affectedRows).toBe(0);
    expect(
      (await db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [id])).affectedRows,
    ).toBe(0);
    expect((await db.query("delete from public.listing_photos where listing_id = $1", [id])).affectedRows).toBe(0);
    await expect(db.query("update public.listings set bidding_enabled = true where id = $1", [id])).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      db.query("insert into public.listings (owner_id, title, status) values ($1, 'Mine', 'published')", [OWNER]),
    ).rejects.toThrow(/row-level security|create the listing as a draft/);
  });
});

describe("platform review (approve_listing / reject_listing)", () => {
  it("is service-role only", async () => {
    const id = await draft(200_000);
    await rpc(OWNER, "listing_publish", { target: id });
    expect(await code(rpc(OWNER, "approve_listing", { target: id }))).toMatch(/permission denied/);
    expect(await code(rpc(OWNER, "reject_listing", { target: id, reason: "x" }))).toMatch(/permission denied/);
  });

  it("approve publishes a pending_review listing and logs it", async () => {
    const id = await draft(200_000);
    await rpc(OWNER, "listing_publish", { target: id });
    expect(await rpc("service", "approve_listing", { target: id })).toMatchObject({ status: "published" });
    expect(await sql("select status from public.listings where id = $1", [id])).toEqual([{ status: "published" }]);
    expect(await sql("select action from public.listing_review_events")).toEqual([{ action: "approved" }]);
    expect(await code(rpc("service", "approve_listing", { target: id }))).toBe("not_pending_review");
  });

  it("approve publishes when payouts were never set up", async () => {
    await sql("delete from public.owner_payout_accounts");
    const id = await draft(200_000);
    await rpc(OWNER, "listing_publish", { target: id });
    expect((await rpc("service", "approve_listing", { target: id })).status).toBe("published");
  });

  it("approve after payouts were turned off pauses it until payouts return", async () => {
    const id = await draft(200_000);
    await rpc(OWNER, "listing_publish", { target: id });
    await payouts(false);
    expect((await rpc("service", "approve_listing", { target: id })).status).toBe("paused");
    expect(await sql("select paused_reason from public.listings where id = $1", [id])).toEqual([
      { paused_reason: "payouts_disabled" },
    ]);
  });

  it("reject returns it to draft with the reason visible to the owner", async () => {
    const id = await draft(200_000);
    await rpc(OWNER, "listing_publish", { target: id });
    expect(await code(rpc("service", "reject_listing", { target: id, reason: "  " }))).toBe("reason_required");
    expect(await rpc("service", "reject_listing", { target: id, reason: " Add the model number " })).toEqual({
      status: "draft",
      reviewNote: "Add the model number",
    });
    await as("authenticated", OWNER);
    expect((await db.query("select status, review_note from public.listings where id = $1", [id])).rows).toEqual([
      { status: "draft", review_note: "Add the model number" },
    ]);
    expect((await rpc(OWNER, "listing_publish", { target: id })).status).toBe("pending_review");
    expect(await sql("select review_note from public.listings where id = $1", [id])).toEqual([{ review_note: null }]);
  });
});
