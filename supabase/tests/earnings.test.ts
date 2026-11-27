// @vitest-environment node
import { OTHER, OWNER, buildSnapshot, book, confirm, openDb, type Db } from "./helpers/handoff-db";
import { completedBooking, payoutsOn } from "./helpers/money-db";

/** Phase 9b: owner earnings summary and per-booking rows. */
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

type Summary = Record<string, number | boolean | string | null>;
type Rows = { total: number; rows: Record<string, unknown>[]; deductions: Record<string, unknown>[] };
const summary = async (who = OWNER) => {
  await t.as("authenticated", who);
  const r = await t.one<Summary>("select public.owner_earnings_summary() as r");
  await t.as("superuser");
  return r;
};
const tab = async (name: string, page = 1, who = OWNER) => {
  await t.as("authenticated", who);
  const r = await t.one<Rows>("select public.owner_earnings_bookings($1, $2) as r", [name, page]);
  await t.as("superuser");
  return r;
};

it("buckets per status: pending, accruing, scheduled, paid, on hold", async () => {
  const upcoming = await book(t, { start: 8, end: 9 });
  await confirm(t, upcoming);
  expect(await summary()).toMatchObject({ pendingCents: 1000, accruingCents: 0, payoutsEnabled: false });
  expect((await tab("pending")).rows).toHaveLength(1);

  const { id: done } = await completedBooking(t);
  expect((await summary()).accruingCents).toBe(1000);
  await payoutsOn(t);
  expect(await summary()).toMatchObject({ scheduledCents: 1000, accruingCents: 0, payoutsEnabled: true });
  expect((await tab("scheduled")).rows[0]).toMatchObject({ bookingId: done, netCents: 1000, status: "scheduled" });

  await t.as("service_role");
  const [item] = await t.one<{ id: string }[]>("select public.claim_due_transfers(10) as r");
  await t.db.query("select public.record_transfer_result($1, 'tr_9', true)", [item!.id]);
  await t.as("superuser");
  expect(await summary()).toMatchObject({ paidCents: 1000, paidLast30Cents: 1000, scheduledCents: 0 });
  expect((await tab("paid")).rows[0]).toMatchObject({ bookingId: done, status: "transferred" });

  await t.db.query("update public.owner_transfers set status = 'paused', paused_reason = 'support' where id = $1", [item!.id]);
  expect((await tab("on_hold")).rows).toHaveLength(1);
});

it("net after refunds, Stripe fees and deductions; open deductions listed on their own", async () => {
  const { id } = await completedBooking(t);
  await t.db.query(
    "select public.booking_queue_refund(b, 200, 'support_partial', false, 200) from public.bookings b where b.id = $1",
    [id],
  );
  await t.db.query(
    `insert into public.owner_deductions (owner_id, booking_id, kind, amount_cents, remaining_cents)
     values ($1, $2, 'cancellation_fee', 50, 50)`,
    [OWNER, id],
  );
  const row = (await tab("scheduled")).rows[0]!;
  expect(row).toMatchObject({ grossCents: 1000, refundsCents: 200, netCents: 800 });
  expect((await tab("scheduled")).deductions).toEqual([expect.objectContaining({ kind: "cancellation_fee", remainingCents: 50 })]);
  expect((await summary()).deductionsCents).toBe(50);
});

it("pages of 10", async () => {
  for (let i = 0; i < 11; i += 1) {
    const id = await book(t, { start: 3 + i * 2, end: 4 + i * 2 });
    await confirm(t, id);
  }
  expect((await tab("pending", 1)).rows).toHaveLength(10);
  const p2 = await tab("pending", 2);
  expect(p2).toMatchObject({ total: 11 });
  expect(p2.rows).toHaveLength(1);
});

it("other owners see nothing; anonymous callers are refused; bad tabs rejected", async () => {
  await completedBooking(t);
  expect(await summary(OTHER)).toMatchObject({ accruingCents: 0, pendingCents: 0 });
  expect((await tab("scheduled", 1, OTHER)).rows).toEqual([]);
  await t.as("authenticated", OWNER);
  await t.fails("select public.owner_earnings_bookings('everything', 1)", /invalid_tab/);
  await t.db.exec("reset role; select set_config('request.jwt.claims', '{\"role\":\"anon\"}', false); set role anon;");
  await t.fails("select public.owner_earnings_summary()", /permission denied/);
});
