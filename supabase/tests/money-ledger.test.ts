// @vitest-environment node
import { buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { claim, completedBooking, deduction, moneyCheck, payoutsOn } from "./helpers/money-db";

/** Phase 9a ledger: append-only, one row per movement, booking_money_check holds after each step. */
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

const kinds = async (id: string) => {
  await t.as("superuser");
  return (
    await t.db.query<{ kind: string; amount_cents: number }>(
      "select kind, amount_cents from public.money_ledger where booking_id = $1 order by created_at, kind",
      [id],
    )
  ).rows.map((r) => `${r.kind}:${r.amount_cents}`);
};

it("rejects update and delete, and clients cannot read it", async () => {
  const { id } = await completedBooking(t);
  await t.fails("update public.money_ledger set amount_cents = 1", /append-only/);
  await t.fails("delete from public.money_ledger", /append-only/);
  await t.as("authenticated", "00000000-0000-4000-8000-00000000000b");
  await t.fails("select * from public.money_ledger", /permission denied/);
  expect(await kinds(id)).toEqual(["charge:1277", "stripe_fee:-67"]);
});

it("checkout, fee, refund, deduction and transfer each write one row and the check holds", async () => {
  await payoutsOn(t);
  const { id, pi } = await completedBooking(t, { complete: false });
  expect((await moneyCheck(t, id)).ok).toBe(true);

  // A repeated fee event is a no-op.
  await t.as("service_role");
  await t.db.query("select public.record_charge_fee($1, 'ch_other', 99)", [pi]);
  expect(await kinds(id)).toEqual(["charge:1277", "stripe_fee:-67"]);

  // Partial refund with an owner part, before the transfer.
  await t.as("superuser");
  await t.db.query(
    `select public.booking_queue_refund(b, 300, 'test_partial', false, 200) from public.bookings b where b.id = $1`,
    [id],
  );
  const refund = await t.one<string>("select id as r from public.payment_refunds where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_refund_result_by_id($1, 're_1', true)", [refund]);
  await t.db.query("select public.record_refund_result_by_id($1, 're_1', true)", [refund]);
  expect((await moneyCheck(t, id)).ok).toBe(true);

  await deduction(t, 100);
  await t.db.query("update public.bookings set status = 'completed' where id = $1", [id]);
  const [due] = await claim(t);
  expect(due!.amountCents).toBe(700);
  await t.as("service_role");
  await t.db.query("select public.record_transfer_result($1, 'tr_1', true)", [due!.id]);
  expect(await kinds(id)).toEqual([
    "charge:1277",
    "stripe_fee:-67",
    "refund:-300",
    "owner_deduction:-100",
    "transfer:-700",
  ]);
  const check = await moneyCheck(t, id);
  expect(check).toMatchObject({ ok: true, ownerTransferred: 700, ownerPending: 0 });
  // 1277 - 300 - 67 = 910 = 700 transferred + 210 retained (77 + 100 platform part + 100 deduction - 67).
  expect(check.platformRetained).toBe(210);
});

it("a transfer reversal event is recorded once and the check still holds", async () => {
  await payoutsOn(t);
  const { id } = await completedBooking(t);
  const [due] = await claim(t);
  await t.as("service_role");
  await t.db.query("select public.record_transfer_result($1, 'tr_r', true)", [due!.id]);
  const ev = { id: "tr_r", amount: 1000, amount_reversed: 400, metadata: {} };
  await t.db.query("select public.apply_stripe_money_event('evt_r1', 'transfer.reversed', now(), $1)", [ev]);
  await t.db.query("select public.apply_stripe_money_event('evt_r2', 'transfer.updated', now(), $1)", [ev]);
  expect((await kinds(id)).filter((k) => k.startsWith("transfer_reversal"))).toEqual(["transfer_reversal:400"]);
  const check = await moneyCheck(t, id);
  expect(check.ownerTransferred).toBe(600);
});

it("a late payment that is refunded in full balances to zero", async () => {
  const { id, pi } = await completedBooking(t, { complete: false });
  await t.as("superuser");
  await t.db.query("select public.booking_queue_refund(b, b.total_cents, 'owner_no_show', true) from public.bookings b where b.id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_refund_result($1, 're_full', true)", [pi]);
  expect(await moneyCheck(t, id)).toMatchObject({ ok: true, ownerPending: 0, platformRetained: -67 });
});
