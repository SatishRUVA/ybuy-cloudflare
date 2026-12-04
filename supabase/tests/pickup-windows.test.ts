// @vitest-environment node
import { LISTING, OWNER, RENTER, OTHER, book, buildSnapshot, isoDate, openDb, slot, type Db } from "./helpers/handoff-db";

/** Phase 8a pickup windows: grid, capacity under lock, required/invalid slots, owner hours. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
});
afterEach(async () => {
  await t.db.close();
});

it("lists the day's windows in the listing timezone with a full flag", async () => {
  await t.as("authenticated", OTHER);
  const slots = await t.one<Array<{ start: string; full: boolean }>>("select public.pickup_slots($1, $2::date) as r", [
    LISTING,
    isoDate(3),
  ]);
  expect(slots.map((s) => new Date(s.start).toISOString())).toEqual([slot(3, 9), slot(3, 10), slot(3, 11)]);
  await book(t);
  await t.as("authenticated", OTHER);
  const after = await t.one<Array<{ full: boolean }>>("select public.pickup_slots($1, $2::date) as r", [
    LISTING,
    isoDate(3),
  ]);
  expect(after.map((s) => s.full)).toEqual([true, false, false]);
});

it("rejects a full, closed, wrong-day, missing or past window", async () => {
  await book(t);
  await expect(book(t, { renter: OTHER })).rejects.toThrow(/pickup_slot_full/);
  await expect(book(t, { renter: OTHER, pickup: slot(3, 8) })).rejects.toThrow(/pickup_slot_invalid/);
  await expect(book(t, { renter: OTHER, pickup: slot(4, 9) })).rejects.toThrow(/pickup_slot_invalid/);
  await expect(book(t, { renter: OTHER, pickup: null })).rejects.toThrow(/pickup_slot_required/);
  // Phase 12a: the listing rules refuse a past start before the window check.
  await expect(book(t, { renter: OTHER, start: -1, end: 2, pickup: slot(-1, 9) })).rejects.toThrow(/start_in_past/);
});

it("an expired booking frees its window", async () => {
  const id = await book(t);
  await t.db.query("update public.bookings set expires_at = now() - interval '1 second' where id = $1", [id]);
  await expect(book(t, { renter: OTHER })).resolves.toBeTruthy();
});

it("enforces max_rental_days", async () => {
  await t.db.query("update public.platform_config set max_rental_days = 2");
  await expect(book(t, { end: 6, ret: slot(6, 10) })).rejects.toThrow(/invalid_dates/);
});

it("weekday-only listing permits the return date rule but has no weekend return slot", async () => {
  const fridayOffset = ((5 - new Date().getUTCDay() + 7) % 7) + 7;
  const saturdayOffset = fridayOffset + 1;
  const fridayDow = new Date(`${isoDate(fridayOffset)}T00:00:00Z`).getUTCDay();
  await t.as("superuser");
  await t.db.query("update public.listings set available_weekdays = array[$2]::integer[] where id = $1", [
    LISTING,
    fridayDow,
  ]);
  await t.db.query("delete from public.listing_pickup_hours where listing_id = $1 and weekday <> $2", [
    LISTING,
    fridayDow,
  ]);
  await t.as("authenticated", OTHER);
  const slots = await t.one<Array<{ start: string }>>(
    "select public.pickup_slots($1, $2::date) as r",
    [LISTING, isoDate(saturdayOffset)],
  );
  expect(slots).toEqual([]);
  await expect(
    book(t, {
      start: fridayOffset,
      end: saturdayOffset,
      pickup: slot(fridayOffset, 9),
      ret: slot(saturdayOffset, 10),
    }),
  ).rejects.toThrow(/pickup_slot_invalid/);
});

it("owner saves timezone and hours; bad input is refused", async () => {
  await t.as("authenticated", OWNER);
  const r = await t.one<{ timezone: string; hours: unknown[] }>(
    `select public.listing_save_pickup_hours($1, 'America/New_York',
       '[{"weekday":1,"open":"08:00","close":"10:00","capacity":2}]'::jsonb) as r`,
    [LISTING],
  );
  expect(r.timezone).toBe("America/New_York");
  expect(r.hours).toHaveLength(1);
  await t.fails(`select public.listing_save_pickup_hours('${LISTING}', 'Mars/Base', '[]'::jsonb)`, /invalid_timezone/);
  await t.fails(
    `select public.listing_save_pickup_hours('${LISTING}', null,
       '[{"weekday":1,"open":"08:00","close":"10:00"},{"weekday":1,"open":"09:00","close":"11:00"}]'::jsonb)`,
    /invalid_hours/,
  );
  await t.as("authenticated", RENTER);
  await t.fails(`select public.listing_save_pickup_hours('${LISTING}', null, '[]'::jsonb)`, /listing_not_found/);
});
