// @vitest-environment node
import { OWNER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { complete, returnedBooking, service } from "./helpers/charges-db";
import { claim, completedBooking, item, moneyCheck, payoutsOn } from "./helpers/money-db";

/**
 * Phase 9d chargebacks: charge.dispute.* events pause untransferred owner items, closing unpauses
 * them, a lost dispute is the platform's loss, and support can recover from the owner.
 */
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

let n = 0;
const dispute = (type: string, o: Record<string, unknown>) =>
  service<{ outcome: string; bookingId?: string }>(t, "select public.apply_stripe_money_event($1, $2, now(), $3) as r", [
    `evt_dp_${++n}`,
    `charge.dispute.${type}`,
    { id: "dp_1", amount: 1500, reason: "fraudulent", status: "needs_response", evidence_due_by: "2026-12-20T00:00:00Z", ...o },
  ]);
const row = () => t.one<Record<string, unknown>>("select to_jsonb(d) as r from public.payment_disputes d where id = 'dp_1'");

describe("open and close", () => {
  it("open pauses untransferred items, notifies the owner and alerts ops; won unpauses", async () => {
    await payoutsOn(t);
    const { id, pi } = await completedBooking(t);
    expect(await dispute("created", { payment_intent: pi })).toMatchObject({ outcome: "dispute_open", bookingId: id });
    expect(await item(t, id)).toMatchObject({ status: "paused", paused_reason: "dispute" });
    expect(await row()).toMatchObject({ kind: "checkout", booking_id: id, evidence_due_by: expect.stringContaining("2026-12-20") });
    expect(await t.one("select count(*)::int as r from public.ops_alerts where kind = 'dispute_opened'")).toBe(1);
    expect(
      await t.one("select count(*)::int as r from public.notifications where user_id = $1 and type = 'payout_on_hold'", [OWNER]),
    ).toBe(1);
    // A paused item is not claimed, even when due.
    await t.db.query("update public.owner_transfers set eligible_at = now() - interval '1 day' where booking_id = $1", [id]);
    expect(await claim(t)).toEqual([]);
    expect((await dispute("closed", { payment_intent: pi, status: "won" })).outcome).toBe("dispute_won");
    expect(await item(t, id)).toMatchObject({ status: "scheduled", paused_reason: null });
    expect(await row()).toMatchObject({ outcome: "won" });
  });

  it("transferred items are untouched; items created during the dispute wait too", async () => {
    await payoutsOn(t);
    const { id, pi } = await completedBooking(t);
    await t.db.query("update public.owner_transfers set status = 'transferred', transferred_at = now() where booking_id = $1", [id]);
    await dispute("created", { payment_intent: pi });
    expect(await item(t, id)).toMatchObject({ status: "transferred" });
    await t.db.query(
      `insert into public.owner_transfers (booking_id, owner_id, kind, gross_cents, amount_cents, status, eligible_at)
       values ($1, $2, 'waiver', 300, 300, 'scheduled', now())`,
      [id, OWNER],
    );
    expect(await t.one("select status as r from public.owner_transfers where booking_id = $1 and kind = 'waiver'", [id])).toBe("paused");
  });

  it("lost: funds withdrawn are the platform's loss and the money still adds up; items unpause", async () => {
    await payoutsOn(t);
    const { id, pi } = await completedBooking(t);
    await dispute("created", { payment_intent: pi });
    await dispute("funds_withdrawn", { payment_intent: pi, withdrawn_cents: 3000 });
    // Cumulative totals: a repeat of the same total records nothing new.
    await dispute("updated", { payment_intent: pi, withdrawn_cents: 3000, status: "under_review" });
    expect(await t.one("select coalesce(sum(amount_cents), 0)::int as r from public.money_ledger where kind = 'dispute_withdrawn'")).toBe(-3000);
    expect((await dispute("closed", { payment_intent: pi, status: "lost", withdrawn_cents: 3000 })).outcome).toBe("dispute_lost");
    expect(await row()).toMatchObject({ outcome: "lost", funds_withdrawn_cents: 3000 });
    expect(await item(t, id)).toMatchObject({ status: "scheduled" });
    expect(await t.one("select count(*)::int as r from public.ops_alerts where kind = 'dispute_lost'")).toBe(1);
    const check = await moneyCheck(t, id);
    expect(check).toMatchObject({ ok: true, disputed: -3000 });
  });

  it("closed before created: the row is created closed and nothing is paused", async () => {
    await payoutsOn(t);
    const { id, pi } = await completedBooking(t);
    expect((await dispute("closed", { payment_intent: pi, status: "won" })).outcome).toBe("dispute_won");
    expect((await dispute("created", { payment_intent: pi })).outcome).toBe("already_closed");
    expect(await row()).toMatchObject({ status: "won", outcome: "won" });
    expect(await item(t, id)).toMatchObject({ status: "scheduled" });
  });

  it("maps hold, fee and balance charges to their booking; unknown charges alert ops", async () => {
    await t.db.query("update public.platform_config set late_fee_daily_rate_bps = 100000, offsession_max_attempts = 1");
    const id = await returnedBooking(t, { lateMinutes: 61, hold: false });
    await complete(t, id);
    const [c] = await service<Array<{ chargeId: string }>>(t, "select public.claim_offsession_charges(10) as r");
    await service(t, "select public.record_offsession_result($1, 'succeeded', 'pi_fee_1', 'ch_fee_1', 10)", [c!.chargeId]);
    await service(t, "select public.apply_stripe_money_event('evt_x1', 'charge.dispute.created', now(), $1)", [
      { id: "dp_fee", charge: "ch_fee_1", amount: 5000, status: "needs_response" },
    ]);
    expect(await t.one("select to_jsonb(d) as r from public.payment_disputes d where id = 'dp_fee'")).toMatchObject({
      kind: "fee",
      booking_id: id,
    });
    await service(t, "select public.apply_stripe_money_event('evt_x2', 'charge.dispute.created', now(), $1)", [
      { id: "dp_nope", charge: "ch_nope", amount: 100, status: "needs_response" },
    ]);
    expect(await t.one("select count(*)::int as r from public.ops_alerts where kind = 'dispute_unmatched'")).toBe(1);
  });
});

describe("recovery from the owner (support only)", () => {
  it("creates a chargeback_recovery deduction, capped at the owner's earnings; clients refused", async () => {
    await payoutsOn(t);
    const { pi } = await completedBooking(t);
    await dispute("created", { payment_intent: pi });
    await t.as("anon");
    await t.fails("select public.recover_dispute_from_owner('dp_1', 100, 'owner at fault')", /permission denied/);
    await t.as("authenticated", OWNER);
    await t.fails("select public.recover_dispute_from_owner('dp_1', 100, 'owner at fault')", /permission denied/);
    await t.as("authenticated", RENTER);
    await t.fails("select public.recover_dispute_from_owner('dp_1', 100, 'owner at fault')", /permission denied/);
    await t.as("service_role");
    await t.fails("select public.recover_dispute_from_owner('dp_1', 0, 'owner at fault')", /invalid_request/);
    await t.as("superuser"); // SQL editor
    await t.fails("select public.recover_dispute_from_owner('dp_1', 1001, 'too much')", /over_owner_earnings/);
    const did = await t.one<string>("select public.recover_dispute_from_owner('dp_1', 600, 'Item was not as listed') as r");
    expect(await t.one("select to_jsonb(d) as r from public.owner_deductions d where id = $1", [did])).toMatchObject({
      kind: "chargeback_recovery",
      amount_cents: 600,
      owner_id: OWNER,
    });
    await t.fails("select public.recover_dispute_from_owner('dp_1', 401, 'again')", /over_owner_earnings/);
    expect(
      await t.one("select count(*)::int as r from public.notifications where user_id = $1 and type = 'owner_deduction'", [OWNER]),
    ).toBe(1);
  });
});
