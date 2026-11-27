// @vitest-environment node
import { OTHER, OWNER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { claim, completedBooking, item, payoutsOn } from "./helpers/money-db";

/** Phase 9a payouts: scheduling, accrual, claiming, retries and transfer events. */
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

const result = async (id: string, ok: boolean, retryable = true) => {
  await t.as("service_role");
  const r = await t.one<{ outcome: string }>("select public.record_transfer_result($1, $2, $3, $4, $5) as r", [
    id,
    ok ? `tr_${id.slice(0, 6)}` : null,
    ok,
    ok ? null : "stripe error",
    retryable,
  ]);
  await t.as("superuser");
  return r.outcome;
};

it("completion schedules the rental share at review_ends_at + payout_delay_hours", async () => {
  await payoutsOn(t);
  await t.db.query("update public.platform_config set payout_delay_hours = 24");
  const { id } = await completedBooking(t);
  const row = await item(t, id);
  expect(row).toMatchObject({ status: "scheduled", gross_cents: 1000, amount_cents: 1000 });
  const delay = await t.one<number>(
    `select extract(epoch from o.eligible_at - b.review_ends_at)::int as r
       from public.owner_transfers o join public.bookings b on b.id = o.booking_id where o.booking_id = $1`,
    [id],
  );
  expect(delay).toBe(24 * 3600);
  expect(await claim(t)).toEqual([]); // not due yet
});

it("payouts off accrue; enabling schedules; disabling accrues again", async () => {
  const { id } = await completedBooking(t);
  expect((await item(t, id))!.status).toBe("accruing");
  expect(await claim(t)).toEqual([]);
  await payoutsOn(t);
  expect((await item(t, id))!.status).toBe("scheduled");
  await payoutsOn(t, OWNER, false);
  expect((await item(t, id))!.status).toBe("accruing");
});

it("claims due items once (pending), sends the amount and source charge, and records success", async () => {
  await payoutsOn(t);
  const { id } = await completedBooking(t);
  const [due, ...rest] = await claim(t);
  expect(rest).toEqual([]);
  expect(due).toMatchObject({ amountCents: 1000, sourceChargeId: `ch_${id.slice(0, 8)}`, transferGroup: `booking_${id}` });
  expect(due!.destination).toMatch(/^acct_/);
  expect(await claim(t)).toEqual([]); // pending is not claimed twice
  expect(await result(due!.id, true)).toBe("transferred");
  expect(await result(due!.id, true)).toBe("already_applied");
  expect(await t.one("select transfer_status as r from public.booking_payments where booking_id = $1", [id])).toBe(
    "transferred",
  );
});

it("waits for the charge id before sending", async () => {
  await payoutsOn(t);
  const { pi } = await completedBooking(t, { charge: null });
  expect(await claim(t)).toEqual([]);
  await t.as("service_role");
  await t.db.query("select public.record_charge_fee($1, 'ch_late', 50)", [pi]);
  expect(await claim(t)).toHaveLength(1);
});

it("retries with backoff, then fails after payout_max_attempts with an ops alert", async () => {
  await payoutsOn(t);
  await t.db.query("update public.platform_config set payout_max_attempts = 2, payout_retry_minutes = 30");
  const { id } = await completedBooking(t);
  const [first] = await claim(t);
  expect(await result(first!.id, false)).toBe("retry");
  const row = await item(t, id);
  expect(row).toMatchObject({ status: "failed", attempts: 1 });
  expect(await claim(t)).toEqual([]); // backoff
  await t.db.query("update public.owner_transfers set next_attempt_at = now() - interval '1 second'");
  const [second] = await claim(t);
  expect(await result(second!.id, false)).toBe("failed");
  expect((await item(t, id))!.next_attempt_at).toBeNull();
  expect(await claim(t)).toEqual([]);
  expect(await t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'payout_failed'")).toBe(1);
});

it("a fatal error fails at once", async () => {
  await payoutsOn(t);
  await completedBooking(t);
  const [due] = await claim(t);
  expect(await result(due!.id, false, false)).toBe("failed");
});

it("skips paused items and SKIP LOCKED keeps two claimers apart", async () => {
  await payoutsOn(t);
  const a = await completedBooking(t);
  await t.db.query("update public.owner_transfers set status = 'paused', paused_reason = 'support' where booking_id = $1", [a.id]);
  expect(await claim(t)).toEqual([]);
  await t.db.query("update public.owner_transfers set status = 'scheduled', paused_reason = null where booking_id = $1", [a.id]);
  expect(await claim(t, 0)).toEqual([]);
  expect(await claim(t, 1)).toHaveLength(1);
});

it("a fully refunded charge cancels the item", async () => {
  await payoutsOn(t);
  const { id } = await completedBooking(t);
  await t.db.query("update public.booking_payments set status = 'refunded' where booking_id = $1", [id]);
  expect(await claim(t)).toEqual([]);
  expect((await item(t, id))!.status).toBe("cancelled");
});

it("an open damage claim doesn't delay the rental share", async () => {
  await payoutsOn(t);
  const { id } = await completedBooking(t, { complete: false });
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set damage_reported_at = now() where id = $1", [id]);
  await t.db.exec("set session_replication_role = origin");
  expect(await item(t, id)).toBeNull();
  expect(await claim(t)).toHaveLength(1);
});

it("transfer events: duplicate and out-of-order are no-ops; metadata matches a pending item", async () => {
  await payoutsOn(t);
  const { id } = await completedBooking(t);
  const [due] = await claim(t);
  const ev = { id: "tr_evt", amount: 1000, amount_reversed: 0, metadata: { owner_transfer_id: due!.id } };
  await t.as("service_role");
  await t.db.query("select public.apply_stripe_money_event('evt_t1', 'transfer.created', now(), $1)", [ev]);
  expect(
    (await t.one<{ outcome: string }>("select public.apply_stripe_money_event('evt_t1', 'transfer.created', now(), $1) as r", [ev]))
      .outcome,
  ).toBe("duplicate");
  expect((await item(t, id))).toMatchObject({ status: "transferred", stripe_transfer_id: "tr_evt" });
  // A late failure report after the event does not move the state back.
  expect(await result(due!.id, false)).toBe("already_applied");
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.money_ledger where kind = 'transfer'")).toBe(1);
});

it("owners see only their own items; clients cannot claim", async () => {
  await payoutsOn(t);
  await completedBooking(t);
  await t.as("authenticated", OWNER);
  expect(await t.one<number>("select count(*)::int as r from public.owner_transfers")).toBe(1);
  await t.as("authenticated", OTHER);
  expect(await t.one<number>("select count(*)::int as r from public.owner_transfers")).toBe(0);
  await t.fails("select public.claim_due_transfers(5)", /permission denied|forbidden/);
});

it("reconcile candidates list stale pending items and payments missing fees", async () => {
  await payoutsOn(t);
  const { id } = await completedBooking(t);
  await completedBooking(t, { charge: null });
  const [due] = await claim(t);
  await t.db.query("update public.owner_transfers set claimed_at = now() - interval '11 minutes' where id = $1", [due!.id]);
  await t.as("service_role");
  const c = await t.one<{ pendingTransfers: Array<{ bookingId: string }>; missingFees: unknown[]; moneyCheckFailures: unknown[] }>(
    "select public.payout_reconcile_candidates(50) as r",
  );
  expect(c.pendingTransfers.map((p) => p.bookingId)).toEqual([id]);
  expect(c.missingFees).toHaveLength(1);
  expect(c.moneyCheckFailures).toEqual([]);
});
