// @vitest-environment node
import { LISTING, RENTER, book, buildSnapshot, confirm, openDb, slot, type Db } from "./helpers/handoff-db";

/** Phase 8a bookings without windows: needs_windows prompt, renter choice, cron auto-assign. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
  // A legacy listing state: no pickup hours yet, so bookings are created without windows.
  await t.db.query("delete from public.listing_pickup_hours where listing_id = $1", [LISTING]);
});
afterEach(async () => {
  await t.db.close();
});

async function hoursBack() {
  await t.as("superuser");
  await t.db.query(
    `insert into public.listing_pickup_hours (listing_id, weekday, open_time, close_time, capacity)
     select $1, d, '09:00', '12:00', 1 from generate_series(0, 6) d`,
    [LISTING],
  );
}

it("flags a confirmed booking without windows; the renter chooses them", async () => {
  const id = await book(t, { pickup: null, ret: null });
  await confirm(t, id);
  expect(await t.one("select needs_windows_at is not null as r from public.bookings where id = $1", [id])).toBe(true);
  await hoursBack();
  await t.as("authenticated", RENTER);
  const s = await t.one<{ actions: string[] }>("select public.get_handoff_state($1) as r", [id]);
  expect(s.actions).toContain("choose_windows");
  await t.db.query("select public.choose_booking_windows($1, $2::timestamptz, $3::timestamptz)", [
    id,
    slot(3, 9),
    slot(5, 11),
  ]);
  await t.as("superuser");
  expect(await t.one("select needs_windows_at is null as r from public.bookings where id = $1", [id])).toBe(true);
});

it("auto-assigns the first open windows close to the start", async () => {
  const id = await book(t, { start: 1, end: 2, pickup: null, ret: null });
  await confirm(t, id);
  await hoursBack();
  await t.as("service_role");
  const r = await t.one<{ assigned: number }>("select public.autoassign_windows() as r");
  expect(r.assigned).toBe(1);
  await t.as("superuser");
  expect(
    await t.one(
      "select array_agg(window_start order by leg) as r from public.booking_legs where booking_id = $1",
      [id],
    ),
  ).toHaveLength(2);
});

it("no open window: both are told once and the booking stays flagged", async () => {
  const id = await book(t, { start: 1, end: 2, pickup: null, ret: null });
  await confirm(t, id);
  await t.as("service_role");
  expect(await t.one("select public.autoassign_windows() as r")).toMatchObject({ unassignable: 1 });
  await t.db.query("select public.autoassign_windows()");
  await t.as("superuser");
  expect(
    await t.one(
      "select count(*)::int as r from public.booking_events where booking_id = $1 and kind = 'windows_unassignable'",
      [id],
    ),
  ).toBe(1);
  expect(await t.one("select needs_windows_at is not null as r from public.bookings where id = $1", [id])).toBe(true);
});
