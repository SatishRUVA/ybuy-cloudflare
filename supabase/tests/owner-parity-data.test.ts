// @vitest-environment node
import { LISTING, OTHER, OWNER, RENTER, book, buildSnapshot, confirm, isoDate, openDb, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); });
beforeEach(async () => { t = await openDb(snapshot); });
afterEach(async () => { await t.db.close(); });

async function call<T>(user: string, sql: string, params: unknown[] = []) {
  await t.as("authenticated", user);
  const result = await t.one<T>(sql, params);
  await t.as("superuser");
  return result;
}

type Row = Record<string, unknown> & { bookingId: string; netCents: number };

it("returns one booking's owner earnings exactly as the earnings list row", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query(`
    insert into public.owner_transfers (booking_id, owner_id, kind, gross_cents, stripe_fee_cents, amount_cents, reversed_cents, status, eligible_at, transferred_at)
    values ($1, $2, 'rental_share', 1000, 30, 970, 0, 'transferred', now(), now()),
           ($1, $2, 'late_fee', 500, 15, 485, 100, 'transferred', now(), now())`, [id, OWNER]);
  const single = await call<Row>(OWNER, "select public.owner_booking_earnings($1) as r", [id]);
  const page = await call<{ rows: Row[] }>(OWNER, "select public.owner_earnings_bookings('paid') as r");
  const row = page.rows.find((r) => r.bookingId === id)!;
  for (const key of ["grossCents", "refundsCents", "lateFeeCents", "damageCents", "waiverCents", "stripeFeesCents",
    "deductionsCents", "reversedCents", "netCents", "status", "transferredAt"]) {
    expect(single[key], key).toEqual(row[key]);
  }
  expect(single).toMatchObject({ netCents: 1355, lateFeeCents: 500, rentalCents: 1000, status: "transferred" });
  expect(await call(RENTER, "select public.owner_booking_earnings($1) as r", [id])).toBeNull();
  expect(await call(OTHER, "select public.owner_booking_earnings($1) as r", [id])).toBeNull();
  await t.as("anon");
  await t.fails("select public.owner_booking_earnings(gen_random_uuid())", /permission denied/);
});

it("uses the owner net before any payout is scheduled", async () => {
  const id = await book(t);
  await confirm(t, id);
  const single = await call<Row>(OWNER, "select public.owner_booking_earnings($1) as r", [id]);
  expect(single).toMatchObject({ grossCents: 1000, netCents: 1000, status: "pending" });
});

it("lists per-listing price, upcoming count and paid-out, scoped to the owner", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query(`
    insert into public.owner_transfers (booking_id, owner_id, kind, gross_cents, amount_cents, reversed_cents, status, eligible_at, transferred_at)
    values ($1, $2, 'rental_share', 1000, 1000, 250, 'transferred', now(), now())`, [id, OWNER]);
  const mine = await call<Array<{ listingId: string; dailyRateCents: number; upcomingCount: number; paidOutCents: number }>>(
    OWNER, "select public.owner_listing_metrics() as r");
  expect(mine).toEqual([expect.objectContaining({ listingId: LISTING, upcomingCount: 1, paidOutCents: 750 })]);
  expect(mine[0]!.dailyRateCents).toBeGreaterThan(0);
  expect(await call(RENTER, "select public.owner_listing_metrics() as r")).toEqual([]);
});

it("returns the calendar for one listing: bookings, blocked ranges and pending extension requests", async () => {
  const id = await book(t, { start: 3, end: 4 });
  await confirm(t, id);
  await t.db.query("insert into public.listing_availability (listing_id, starts_on, ends_on, kind) values ($1, $2, $3, 'blocked')",
    [LISTING, isoDate(10), isoDate(12)]);
  await t.db.query(`
    insert into public.booking_extensions
      (booking_id, original_end_date, new_end_date, pickup_slot_start, window_start, window_end,
       expires_at, rental_cents, service_fee_cents, total_cents, charge_class, idempotency_key, approval_required)
    values ($1, $2::date, $2::date + 2, now() + interval '5 days', now() + interval '5 days', now() + interval '6 days',
            now() + interval '4 hours', 100, 0, 100, 'charge', 'parity-ext', true)`, [id, isoDate(4)]);
  type Cal = { bookings: Array<{ bookingId: string }>; requests: Array<{ startDate: string; endDate: string }>; blocked: unknown[] };
  const cal = await call<Cal>(OWNER, "select public.owner_listing_calendar($1, $2, $3) as r", [LISTING, isoDate(0), isoDate(30)]);
  expect(cal.bookings.map((b) => b.bookingId)).toEqual([id]);
  expect(cal.blocked).toEqual([{ startsOn: isoDate(10), endsOn: isoDate(12) }]);
  expect(cal.requests).toEqual([{ bookingId: id, startDate: isoDate(5), endDate: isoDate(6) }]);
  const empty = await call<Cal>(OWNER, "select public.owner_listing_calendar($1, $2, $3) as r", [LISTING, isoDate(40), isoDate(60)]);
  expect(empty).toEqual({ bookings: [], requests: [], blocked: [] });
  expect(await call(RENTER, "select public.owner_listing_calendar($1, $2, $3) as r", [LISTING, isoDate(0), isoDate(30)])).toBeNull();
  await t.as("authenticated", OWNER);
  await t.fails("select public.owner_listing_calendar($1, $2, $3)", /invalid_range/, [LISTING, isoDate(30), isoDate(0)]);
});

it("builds monthly paid-out history in the profile zone that agrees with owner_paid_out_cents", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query("update public.profiles set time_zone = 'America/Los_Angeles' where id = $1", [OWNER]);
  await t.db.query(`
    insert into public.owner_transfers (booking_id, owner_id, kind, gross_cents, amount_cents, reversed_cents, status, eligible_at, transferred_at)
    values
      ($1, $2, 'late_fee', 1000, 1000, 100, 'transferred', now(),
       date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles' - interval '1 minute'),
      ($1, $2, 'damage', 1000, 1000, 200, 'transferred', now(),
       date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles')`, [id, OWNER]);
  type History = { timeZone: string; months: Array<{ month: string; paidOutCents: number }>;
    items: Array<{ listingId: string; paidOutCents: number; bookings: number }> };
  const h = await call<History>(OWNER, "select public.owner_earnings_history(6) as r");
  expect(h.timeZone).toBe("America/Los_Angeles");
  expect(h.months).toHaveLength(6);
  expect(h.months.at(-1)!.paidOutCents).toBe(800);
  expect(h.months.at(-2)!.paidOutCents).toBe(900);
  const overview = await call<{ paidOutThisMonthCents: number }>(OWNER, "select public.activity_overview() as r");
  expect(h.months.at(-1)!.paidOutCents).toBe(overview.paidOutThisMonthCents);
  expect(h.items).toEqual([expect.objectContaining({ listingId: LISTING, paidOutCents: 1700, bookings: 1 })]);
  const renter = await call<History>(RENTER, "select public.owner_earnings_history() as r");
  expect(renter.items).toEqual([]);
  expect(renter.months.every((m) => m.paidOutCents === 0)).toBe(true);
});
