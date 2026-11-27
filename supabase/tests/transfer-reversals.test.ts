// @vitest-environment node
import { buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { completedBooking, payoutsOn } from "./helpers/money-db";

/** Phase 9b: owner-share refunds reduce the item before transfer, reverse it after. */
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

const item = (id: string) =>
  t.one<{ status: string; gross_cents: number; amount_cents: number }>(
    "select to_jsonb(o) as r from public.owner_transfers o where booking_id = $1 and kind = 'rental_share'",
    [id],
  );
const refund = (id: string, cents: number, owner: number, reason: string) =>
  t.db.query("select public.booking_queue_refund(b, $2, $3, false, $4) from public.bookings b where b.id = $1", [
    id,
    cents,
    reason,
    owner,
  ]);

async function transferred() {
  const { id } = await completedBooking(t);
  await payoutsOn(t);
  await t.as("service_role");
  const [claimed] = await t.one<{ id: string }[]>("select public.claim_due_transfers(10) as r");
  await t.db.query("select public.record_transfer_result($1, 'tr_1', true)", [claimed!.id]);
  await t.as("superuser");
  return id;
}

it("before transfer the item is reduced", async () => {
  const { id } = await completedBooking(t);
  expect((await item(id)).gross_cents).toBe(1000);
  await refund(id, 300, 300, "support_partial");
  expect(await item(id)).toMatchObject({ gross_cents: 700, amount_cents: 700, status: "accruing" });
  expect(await t.one<number>("select count(*)::int as r from public.transfer_reversals")).toBe(0);
});

it("after transfer a reversal is queued, sent once and recorded in the ledger once", async () => {
  const id = await transferred();
  await refund(id, 300, 300, "support_partial");
  expect(await t.one("select status as r from public.transfer_reversals")).toBe("pending");
  await t.as("service_role");
  const [r] = await t.one<{ id: string; transferId: string; amountCents: number }[]>("select public.claim_due_reversals(10) as r");
  expect(r).toMatchObject({ transferId: "tr_1", amountCents: 300 });
  expect(await t.one<unknown[]>("select public.claim_due_reversals(10) as r")).toEqual([]);
  await t.db.query("select public.record_reversal_result($1, 'trr_1', true, null, 300)", [r!.id]);
  // The transfer.reversed webhook for the same amount is a no-op.
  await t.db.query("select public.apply_stripe_money_event('evt_rev', 'transfer.reversed', now(), $1)", [
    { id: "tr_1", amount: 1000, amount_reversed: 300, metadata: {} },
  ]);
  await t.as("superuser");
  expect(await t.one<number>("select sum(amount_cents)::int as r from public.money_ledger where kind = 'transfer_reversal'")).toBe(300);
  // Once the renter's refund is sent too, the books balance.
  const rf = await t.one<string>("select id as r from public.payment_refunds where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_refund_result_by_id($1, 're_1', true)", [rf]);
  expect((await t.one<{ ok: boolean }>("select public.booking_money_check($1) as r", [id])).ok).toBe(true);
});

it("over the transferable remainder: capped, the rest becomes a deduction", async () => {
  const id = await transferred();
  await t.as("superuser");
  await t.db.query(
    "select public.queue_transfer_reversal(b, 1200, 'chargeback') from public.bookings b where b.id = $1",
    [id],
  );
  expect(await t.one<number>("select amount_cents as r from public.transfer_reversals")).toBe(1000);
  expect(await t.one("select to_jsonb(d) - 'id' - 'created_at' - 'updated_at' - 'owner_id' - 'booking_id' as r from public.owner_deductions d"))
    .toMatchObject({ kind: "refund_recovery", amount_cents: 200, remaining_cents: 200, status: "open" });
});

it("the same reason twice gives one reversal", async () => {
  const id = await transferred();
  await t.as("superuser");
  const q = (r: string) =>
    t.one<{ outcome: string }>("select public.queue_transfer_reversal(b, 100, $2) as r from public.bookings b where b.id = $1", [id, r]);
  expect((await q("x")).outcome).toBe("reversal_queued");
  expect((await q("x")).outcome).toBe("duplicate");
  expect(await t.one<number>("select count(*)::int as r from public.transfer_reversals")).toBe(1);
});

it("a failed reversal retries, then fails with an ops alert", async () => {
  const id = await transferred();
  await refund(id, 100, 100, "support_partial");
  await t.db.query("update public.platform_config set payout_max_attempts = 1");
  await t.as("service_role");
  const [r] = await t.one<{ id: string }[]>("select public.claim_due_reversals(10) as r");
  expect((await t.one<{ outcome: string }>("select public.record_reversal_result($1, null, false, 'boom') as r", [r!.id])).outcome).toBe("failed");
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'reversal_failed'")).toBe(1);
});
