// @vitest-environment node
import { RENTER, book, buildSnapshot, confirm, openDb, status, type Db } from "./helpers/handoff-db";

/** Phase 8a deposit holds: placement timing, requires_action deadline, renewal, release, races. */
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

type Claim = { holdId: string; bookingId: string; idempotencyKey: string; amountCents: number; customerId: string };

async function claim() {
  await t.as("service_role");
  return t.one<Claim[]>("select public.hold_candidates(50) as r");
}
async function result(hold: string, pi: string, s: string, captureBefore: string | null = null) {
  await t.as("service_role");
  return t.one<{ outcome: string; cancelPaymentIntentId?: string | null }>(
    "select public.record_hold_result($1, $2, $3, $4::timestamptz, false, null) as r",
    [hold, pi, s, captureBefore],
  );
}
async function soon(id: string, hours = 2) {
  await t.as("superuser");
  await t.db.query(
    `update public.booking_legs set window_start = now() + make_interval(hours => $2),
       window_end = now() + make_interval(hours => $2 + 1) where booking_id = $1 and leg = 'pickup'`,
    [id, hours],
  );
}
async function readyWithHold(id: string, pi: string, captureBefore: string | null = null) {
  await confirm(t, id);
  await soon(id);
  const [c] = await claim();
  await result(c!.holdId, pi, "authorized", captureBefore);
}

it("places a hold only within hold_lead_hours of the pickup window", async () => {
  const id = await book(t);
  await confirm(t, id);
  await soon(id, 48);
  expect(await claim()).toEqual([]);
  await soon(id, 2);
  const [c] = await claim();
  expect(c).toMatchObject({ bookingId: id, amountCents: 5000, customerId: "cus_test" });
  expect(c!.idempotencyKey).toBe(`hold:${id}:1`);
  expect(await claim()).toEqual([]);
  expect((await result(c!.holdId, "pi_h1", "authorized")).outcome).toBe("authorized");
  expect(await status(t, id)).toBe("ready");
});

it("requires_action sets a deadline; missing it is a renter no-show", async () => {
  const id = await book(t);
  await confirm(t, id);
  await soon(id, 3);
  const [c] = await claim();
  expect((await result(c!.holdId, "pi_h1", "requires_action")).outcome).toBe("requires_action");
  await t.as("authenticated", RENTER);
  const s = await t.one<{ actions: string[] }>("select public.get_handoff_state($1) as r", [id]);
  expect(s.actions).toContain("confirm_hold");
  await t.as("superuser");
  await t.db.query("update public.bookings set hold_deadline_at = now() - interval '1 minute' where id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.advance_booking_states()");
  expect(await status(t, id)).toBe("no_show");
  await t.as("superuser");
  expect(await t.one("select no_show_party as r from public.bookings where id = $1", [id])).toBe("renter");
});

it("logs reminders once per threshold, sending only the nearest", async () => {
  const id = await book(t);
  await confirm(t, id);
  await soon(id, 10);
  const [c] = await claim();
  await result(c!.holdId, "pi_h1", "requires_action");
  await t.as("service_role");
  expect(await t.one("select public.hold_reminder_candidates() as r")).toEqual([{ bookingId: id, hours: 24 }]);
  expect(await t.one("select public.hold_reminder_candidates() as r")).toEqual([]);
});

it("a hold authorized after cancellation is released", async () => {
  const id = await book(t);
  await confirm(t, id);
  await soon(id);
  const [c] = await claim();
  await t.as("superuser");
  await t.db.query("update public.bookings set status = 'cancelled' where id = $1", [id]);
  const r = await result(c!.holdId, "pi_late", "authorized");
  expect(r).toMatchObject({ outcome: "release_required", cancelPaymentIntentId: "pi_late" });
  await t.as("service_role");
  const rel = await t.one<Array<{ paymentIntentId: string; holdId: string }>>(
    "select public.hold_release_candidates() as r",
  );
  expect(rel.map((x) => x.paymentIntentId)).toEqual(["pi_late"]);
  await t.db.query("select public.record_hold_released($1, true)", [rel[0]!.holdId]);
  expect(await t.one("select public.hold_release_candidates() as r")).toEqual([]);
});

it("renews before capture_before: new hold first, then the old is cancelled", async () => {
  const id = await book(t);
  await readyWithHold(id, "pi_old", new Date(Date.now() + 3600_000).toISOString());
  await t.as("service_role");
  const ren = await t.one<Claim[]>("select public.hold_renewal_candidates() as r");
  expect(ren).toHaveLength(1);
  expect(ren[0]!.idempotencyKey).toBe(`hold:${id}:2`);
  expect(await t.one("select public.hold_renewal_candidates() as r")).toEqual([]);
  const r = await result(ren[0]!.holdId, "pi_new", "authorized");
  expect(r).toMatchObject({ outcome: "authorized", cancelPaymentIntentId: "pi_old" });
  await t.as("superuser");
  expect(
    await t.one("select array_agg(status order by seq) as r from public.booking_holds where booking_id = $1", [id]),
  ).toEqual(["replaced", "authorized"]);
});

it("a failed renewal flags the booking; a renewal racing a release is released", async () => {
  const id = await book(t);
  await readyWithHold(id, "pi_old", new Date(Date.now() + 3600_000).toISOString());
  await t.as("service_role");
  const [ren] = await t.one<Claim[]>("select public.hold_renewal_candidates() as r");
  expect((await result(ren!.holdId, "pi_new", "requires_action")).outcome).toBe("renewal_failed");
  await t.as("superuser");
  expect(
    await t.one("select hold_renewal_failed_at is not null as r from public.bookings where id = $1", [id]),
  ).toBe(true);

  await t.db.query("update public.bookings set hold_renewal_failed_at = null where id = $1", [id]);
  await t.as("service_role");
  const [ren2] = await t.one<Claim[]>("select public.hold_renewal_candidates() as r");
  await t.as("superuser");
  await t.db.query("update public.bookings set status = 'no_show', no_show_party = 'owner' where id = $1", [id]);
  expect((await result(ren2!.holdId, "pi_new2", "authorized")).outcome).toBe("release_required");
});

it("webhook: capturable amount authorizes a requires_action hold; canceled re-arms it", async () => {
  const id = await book(t);
  await confirm(t, id);
  await soon(id);
  const [c] = await claim();
  await result(c!.holdId, "pi_h", "requires_action");
  await t.as("service_role");
  const ev = (eid: string, type: string, amount = 5000) =>
    t.one<{ outcome: string }>("select public.apply_stripe_event($1, $2, now(), null, null, 'pi_h', $3, null) as r", [
      eid,
      type,
      amount,
    ]);
  expect((await ev("evt_1", "payment_intent.amount_capturable_updated")).outcome).toBe("authorized");
  expect((await ev("evt_1", "payment_intent.amount_capturable_updated")).outcome).toBe("duplicate");
  expect(await status(t, id)).toBe("ready");
  await t.as("service_role");
  expect((await ev("evt_2", "payment_intent.canceled", 0)).outcome).toBe("hold_lost");
  expect(await status(t, id)).toBe("confirmed");
});

it("clients cannot read holds", async () => {
  await t.as("authenticated", RENTER);
  await t.fails("select * from public.booking_holds", /permission denied/);
  await t.fails("select public.hold_candidates(1)", /permission denied|forbidden/);
});
