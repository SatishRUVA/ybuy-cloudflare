// @vitest-environment node
import { buildSnapshot, book, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 9a: several refunds per payment, one per reason, capped at the charge. */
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

async function paid() {
  const id = await book(t);
  await confirm(t, id);
  return id;
}

const queue = (id: string, cents: number, reason: string) =>
  t.one<number>(
    "select public.booking_queue_refund(b, $2, $3, false) as r from public.bookings b where b.id = $1",
    [id, cents, reason],
  );

it("two reasons on one payment give two rows; the same reason twice gives one", async () => {
  const id = await paid();
  expect(await queue(id, 100, "reason_a")).toBe(100);
  expect(await queue(id, 200, "reason_b")).toBe(200);
  expect(await queue(id, 200, "reason_b")).toBe(0);
  const keys = (
    await t.db.query<{ idempotency_key: string }>(
      "select idempotency_key from public.payment_refunds where booking_id = $1 order by amount_cents",
      [id],
    )
  ).rows.map((r) => r.idempotency_key);
  expect(keys).toEqual([`refund:${id}:reason_a`, `refund:${id}:reason_b`]);
});

it("total refunds never exceed the charge", async () => {
  const id = await paid();
  expect(await queue(id, 1000, "reason_a")).toBe(1000);
  expect(await queue(id, 1000, "reason_b")).toBe(277);
  expect(await queue(id, 1, "reason_c")).toBe(0);
});

it("owner parts reduce the owner net; refunded_cents counts each success once", async () => {
  const id = await paid();
  await t.db.query("select public.booking_queue_refund(b, 500, 'x', false, 400) from public.bookings b where b.id = $1", [id]);
  expect(await t.one<number>("select public.booking_owner_net_cents(b) as r from public.bookings b where b.id = $1", [id])).toBe(600);
  const r = await t.one<string>("select id as r from public.payment_refunds where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.record_refund_result_by_id($1, 're_x', true)", [r]);
  await t.db.query("select public.record_refund_result_by_id($1, 're_x', true)", [r]);
  await t.as("superuser");
  expect(await t.one<number>("select refunded_cents as r from public.booking_payments where booking_id = $1", [id])).toBe(500);
});

it("a Dashboard refund is recorded as support and flagged, without changing the owner share", async () => {
  const id = await paid();
  const pi = await t.one<string>("select payment_intent_id as r from public.booking_payments where booking_id = $1", [id]);
  await t.as("service_role");
  const res = await t.one<{ outcome: string }>(
    "select public.apply_stripe_money_event('evt_d', 'refund.created', now(), $1) as r",
    [{ id: "re_dash", amount: 250, status: "succeeded", payment_intent: pi, metadata: {} }],
  );
  expect(res.outcome).toBe("recorded_unknown");
  expect(
    (await t.one<{ outcome: string }>("select public.apply_stripe_money_event('evt_d', 'refund.created', now(), '{}') as r"))
      .outcome,
  ).toBe("duplicate");
  await t.as("superuser");
  expect(
    await t.one("select to_jsonb(r) - 'id' - 'created_at' - 'updated_at' - 'payment_intent_id' - 'booking_id' as r from public.payment_refunds r"),
  ).toMatchObject({ actor: "support", reason: "dashboard", owner_cents: 0, status: "created" });
  expect(await t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'unknown_refund'")).toBe(1);
  expect(await t.one<number>("select public.booking_owner_net_cents(b) as r from public.bookings b where b.id = $1", [id])).toBe(1000);
});

it("ignores an older failed refund event after success and alerts support", async () => {
  const id = await paid();
  await queue(id, 100, "reason_a");
  const r = await t.one<string>("select id as r from public.payment_refunds where booking_id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.apply_stripe_money_event('evt_refund_ok', 'refund.updated', now(), $1)", [
    { id: "re_f", amount: 100, status: "succeeded", metadata: { payment_refund_id: r } },
  ]);
  await t.db.query("select public.apply_stripe_money_event('evt_refund_old_failure', 'refund.failed', now() - interval '1 minute', $1)", [
    { id: "re_f", amount: 100, status: "failed", metadata: { payment_refund_id: r } },
  ]);
  await t.as("superuser");
  expect(await t.one<number>("select sum(amount_cents)::int as r from public.money_ledger where kind = 'refund'")).toBe(-100);
  expect(await t.one<string>("select status as r from public.payment_refunds where id = $1", [r])).toBe("created");
  expect(await t.one<number>("select refunded_cents as r from public.booking_payments where booking_id = $1", [id])).toBe(100);
  expect(await t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'refund_event_out_of_order'")).toBe(1);
});

it("clients cannot record refund results", async () => {
  await t.as("authenticated", "00000000-0000-4000-8000-00000000000b");
  await t.fails(
    "select public.record_refund_result_by_id('00000000-0000-4000-8000-000000000000', null, true)",
    /permission denied|forbidden/,
  );
});
