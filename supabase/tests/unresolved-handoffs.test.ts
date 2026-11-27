// @vitest-environment node
import {
  RENTER,
  OWNER,
  authorizeHold,
  book,
  buildSnapshot,
  confirm,
  legId,
  openDb,
  openWindow,
  pastWindow,
  status,
  type Db,
} from "./helpers/handoff-db";

/** Phase 8a: an unreported missed handoff is reminded at +6h and becomes unresolved at +48h. */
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

/** A ready booking whose pickup window ended `hoursAgo` hours ago (grace included in the cron). */
async function missedPickup(hoursAgo: number) {
  const id = await book(t);
  await confirm(t, id);
  await authorizeHold(t, id);
  await t.as("superuser");
  await t.db.query(
    `update public.booking_legs set window_start = now() - make_interval(hours => $2 + 1),
            window_end = now() - make_interval(hours => $2) where booking_id = $1 and leg = 'pickup'`,
    [id, hoursAgo],
  );
  return id;
}

async function run() {
  await t.as("service_role");
  return t.one<{ reminded: number; unresolved: number }>("select public.advance_unresolved_handoffs() as r");
}

async function events(id: string, kind: string) {
  await t.as("superuser");
  return t.one<number>("select count(*)::int as r from public.booking_events where booking_id = $1 and kind = $2", [
    id,
    kind,
  ]);
}

it("does nothing before the reminder time", async () => {
  const id = await missedPickup(3);
  expect(await run()).toEqual({ reminded: 0, unresolved: 0 });
  expect(await status(t, id)).toBe("ready");
});

it("reminds both parties once after 6h and keeps the booking ready", async () => {
  const id = await missedPickup(7);
  expect(await run()).toEqual({ reminded: 1, unresolved: 0 });
  expect(await run()).toEqual({ reminded: 0, unresolved: 0 });
  expect(await events(id, "handoff_report_reminder")).toBe(1);
  expect(await status(t, id)).toBe("ready");
});

it("becomes unresolved at 48h: hold released, no refund queued, units kept", async () => {
  const id = await missedPickup(49);
  expect(await run()).toMatchObject({ unresolved: 1 });
  expect(await status(t, id)).toBe("unresolved");
  expect(await events(id, "handoff_unresolved")).toBe(1);
  await t.as("superuser");
  expect(await t.one("select count(*)::int as r from public.payment_refunds where booking_id = $1", [id])).toBe(0);
  expect(await t.one("select status as r from public.booking_payments where booking_id = $1", [id])).toBe("paid");
  expect(await t.one("select status as r from public.booking_holds where booking_id = $1", [id])).toBe("released");
  expect(
    await t.one(
      "select public.booking_holds_stock(status, expires_at) as r from public.bookings where id = $1",
      [id],
    ),
  ).toBe(true);
  expect(await t.one("select unresolved_at is not null as r from public.bookings where id = $1", [id])).toBe(true);
  await t.as("service_role");
  expect(await t.one<unknown[]>("select public.hold_release_candidates() as r")).toHaveLength(1);
});

it("a pending reschedule proposal stops both the reminder and the unresolved move", async () => {
  const id = await missedPickup(49);
  await t.as("authenticated", RENTER);
  const leg = await legId(t, id, "pickup");
  await t.as("authenticated", RENTER);
  await t.db.query("select public.propose_reschedule($1, $2::timestamptz, null)", [
    leg,
    new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10) + "T09:00:00Z",
  ]);
  expect(await run()).toEqual({ reminded: 0, unresolved: 0 });
  expect(await status(t, id)).toBe("ready");
});

it("a completed handoff is never reminded", async () => {
  const id = await book(t);
  await confirm(t, id);
  await authorizeHold(t, id);
  await openWindow(t, id, "pickup");
  const leg = await legId(t, id, "pickup");
  await t.as("authenticated", RENTER);
  const { pin } = await t.one<{ pin: string }>("select public.issue_handoff_pin($1) as r", [leg]);
  await t.as("authenticated", OWNER);
  await t.db.query("select public.verify_handoff_pin($1, $2)", [leg, pin]);
  await pastWindow(t, id, "pickup");
  await t.as("superuser");
  await t.db.query(
    "update public.booking_legs set window_end = now() - interval '60 hours', window_start = now() - interval '61 hours' where id = $1",
    [leg],
  );
  expect(await run()).toEqual({ reminded: 0, unresolved: 0 });
});

it("only the service role can run it", async () => {
  await t.as("authenticated", RENTER);
  await t.fails("select public.advance_unresolved_handoffs()", /permission denied/);
});

it("dashboards list the new states with their badges and next actions", async () => {
  const id = await book(t);
  await confirm(t, id);
  await authorizeHold(t, id);
  await t.as("authenticated", RENTER);
  type Items = { items: Array<{ id: string; status: string; nextAction?: string; needsWindows: boolean }> };
  const upcoming = await t.one<Items>("select public.dashboard_renter_bookings('upcoming') as r");
  expect(upcoming.items.find((x) => x.id === id)).toMatchObject({ status: "ready", needsWindows: false });
  expect(await t.one("select (public.dashboard_badges() ->> 'renting')::int as r")).toBe(1);
  await t.as("authenticated", OWNER);
  const owned = await t.one<Items>("select public.dashboard_owner_bookings() as r");
  expect(owned.items.find((x) => x.id === id)).toMatchObject({ status: "ready" });

  await t.as("superuser");
  await t.db.query("update public.bookings set needs_windows_at = now() where id = $1", [id]);
  await t.as("authenticated", RENTER);
  const needs = await t.one<Items>("select public.dashboard_renter_bookings('upcoming') as r");
  expect(needs.items.find((x) => x.id === id)).toMatchObject({ needsWindows: true, nextAction: "choose_windows" });
  expect(await t.one("select (public.dashboard_renter_counts() ->> 'needsWindows')::int as r")).toBe(1);

  await t.as("superuser");
  await t.db.query("update public.bookings set needs_windows_at = null where id = $1", [id]);
  await t.db.query("update public.bookings set status = 'unresolved' where id = $1", [id]);
  await t.as("authenticated", RENTER);
  const active = await t.one<Items>("select public.dashboard_renter_bookings('active') as r");
  expect(active.items.find((x) => x.id === id)).toMatchObject({ status: "unresolved", nextAction: "resolve_handoff" });
  expect(await t.one("select (public.dashboard_badges() ->> 'renting')::int as r")).toBe(1);
  await t.as("authenticated", OWNER);
  expect(await t.one("select (public.dashboard_badges() ->> 'owning')::int as r")).toBe(1);
  expect(await t.one("select (public.dashboard_owner_summary() ->> 'upcomingBookings')::int as r")).toBe(1);
});

it("support can resolve it by hand: no-show with a refund, or back to confirmed", async () => {
  const id = await missedPickup(49);
  await run();
  await t.as("superuser");
  const r = await t.one<{ refundCents: number }>(
    "select public.booking_mark_no_show(b, 'owner', null) as r from public.bookings b where b.id = $1",
    [id],
  );
  expect(r.refundCents).toBe(1277);
  expect(await status(t, id)).toBe("no_show");

  const other = await missedPickup(49);
  await run();
  await t.as("superuser");
  await t.db.query("update public.bookings set status = 'confirmed' where id = $1", [other]);
  expect(await status(t, other)).toBe("confirmed");
  await t.fails("update public.bookings set status = 'completed' where id = '" + id + "'", /invalid booking status change/);
});
