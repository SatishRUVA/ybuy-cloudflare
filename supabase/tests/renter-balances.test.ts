// @vitest-environment node
import { OWNER, RENTER, book, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { charges, complete, items, returnedBooking, service } from "./helpers/charges-db";
import { moneyCheck } from "./helpers/money-db";

/**
 * Phase 9d: a fee charge the card couldn't collect becomes a renter balance. It blocks new
 * bookings, bids and auction payments until paid (Checkout) or offset from the renter's own
 * payouts. Plus the 9c fixes: retries only after a recorded failure; bank confirmation deadline.
 * Late fee here: 1 late day x 5000 (rate 100%, daily rate 500 x 10), no hold, so all off-session.
 */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.query("update public.platform_config set late_fee_daily_rate_bps = 100000, offsession_max_attempts = 1");
});
afterEach(async () => {
  await t.db.close();
});

type Claim = { chargeId: string; idempotencyKey: string };

async function lateCharge() {
  const id = await returnedBooking(t, { lateMinutes: 61, hold: false });
  await complete(t, id);
  return id;
}

async function unpaid() {
  const id = await lateCharge();
  const [c] = await service<Claim[]>(t, "select public.claim_offsession_charges(10) as r");
  await service(t, "select public.record_offsession_result($1, 'failed', 'pi_off_x', null, null, 'card_declined')", [c!.chargeId]);
  const bal = await t.one<Record<string, unknown>>("select to_jsonb(r) as r from public.renter_balances r where booking_id = $1", [id]);
  return { id, bal: bal as { id: string; amount_cents: number; status: string } };
}

const balanceEvent = (eventId: string, balanceId: string, extra: Record<string, unknown> = {}) =>
  service<{ outcome: string }>(t, "select public.apply_stripe_money_event($1, 'checkout.session.completed', now(), $2) as r", [
    eventId,
    {
      id: "cs_bal_1",
      metadata: { kind: "balance", balance_id: balanceId },
      payment_intent: "pi_bal_1",
      amount_total: 5000,
      payment_status: "paid",
      charge_id: "ch_bal_1",
      fee_cents: 175,
      ...extra,
    },
  ]);

const ownerItemFor = async (owner: string, kind: string) => {
  await t.as("superuser");
  const { rows } = await t.db.query<{ r: Record<string, unknown> }>(
    "select to_jsonb(o) as r from public.owner_transfers o where owner_id = $1 and kind = $2",
    [owner, kind],
  );
  return rows[0]?.r ?? null;
};

describe("balance from a failed charge", () => {
  it("retries used up: the charge moves to an open balance and a balance_due notification", async () => {
    const { id, bal } = await unpaid();
    expect(bal).toMatchObject({ amount_cents: 5000, remaining_cents: 5000, status: "open", kind: "late_fee", owner_id: OWNER });
    expect((await charges(t, id))[0]).toMatchObject({ status: "moved_to_balance" });
    expect(
      await t.one("select count(*)::int as r from public.notifications where user_id = $1 and type = 'balance_due'", [RENTER]),
    ).toBe(1);
    expect(await t.one("select count(*)::int as r from public.notification_emails e join public.notifications n on n.id = e.notification_id where n.type = 'balance_due'")).toBe(1);
  });

  it("blocks booking, bidding and auction payment with unpaid_balance", async () => {
    await unpaid();
    await expect(book(t, { start: 12, end: 13 })).rejects.toThrow(/unpaid_balance/);
    await t.as("authenticated", RENTER);
    await t.fails("select public.place_bid('00000000-0000-4000-8000-0000000000ff', 1000)", /unpaid_balance/);
    await t.as("service_role");
    await t.fails(
      "select public.auction_start_payment('00000000-0000-4000-8000-0000000000ff', $1, now() + interval '30 minutes')",
      /unpaid_balance/,
      [RENTER],
    );
    await t.as("superuser");
    // Someone else is not blocked.
    await t.as("authenticated", OWNER);
    await t.fails("select public.place_bid('00000000-0000-4000-8000-0000000000ff', 1000)", /auction_not_found|not_eligible|own_auction/);
  });

  it("the unchecked inner functions are not callable by clients", async () => {
    await t.as("authenticated", RENTER);
    await t.fails("select public.place_bid_unchecked('00000000-0000-4000-8000-0000000000ff', 1000)", /permission denied/);
    await t.fails("select public.offset_available_cents($1)", /permission denied/, [RENTER]);
  });
});

describe("Pay now", () => {
  it("checkout start: key balance:<id>:<attempt>, renter only", async () => {
    const { bal } = await unpaid();
    const first = await service<Record<string, unknown>>(t, "select public.balance_checkout_start($1, $2) as r", [bal.id, RENTER]);
    expect(first).toMatchObject({ amountCents: 5000, idempotencyKey: `balance:${bal.id}:1`, expiresMinutes: 60, customerId: "cus_test" });
    const second = await service<Record<string, unknown>>(t, "select public.balance_checkout_start($1, $2) as r", [bal.id, RENTER]);
    expect(second.idempotencyKey).toBe(`balance:${bal.id}:2`);
    await t.as("service_role");
    await t.fails("select public.balance_checkout_start($1, $2)", /balance_not_found/, [bal.id, OWNER]);
  });

  it("paid event: balance paid, block lifted, owner item from that charge net of Stripe's fee, money adds up", async () => {
    const { id, bal } = await unpaid();
    expect((await balanceEvent("evt_bal_1", bal.id)).outcome).toBe("balance_paid");
    expect(await t.one("select to_jsonb(r) as r from public.renter_balances r where id = $1", [bal.id])).toMatchObject({
      status: "paid",
      remaining_cents: 0,
      charge_id: "ch_bal_1",
      stripe_fee_cents: 175,
    });
    expect(await items(t, id)).toEqual([
      expect.objectContaining({
        kind: "balance_paid",
        source_part: "balance_late_fee",
        source_charge_id: "ch_bal_1",
        gross_cents: 5000,
        stripe_fee_cents: 175,
        amount_cents: 4825,
      }),
    ]);
    expect((await moneyCheck(t, id)).ok).toBe(true);
    await expect(book(t, { start: 12, end: 13 })).resolves.toMatch(/-/);
    // Duplicate delivery and a second event for the same payment are no-ops.
    expect((await balanceEvent("evt_bal_1", bal.id)).outcome).toBe("duplicate");
    expect((await balanceEvent("evt_bal_2", bal.id)).outcome).toBe("already_applied");
    expect(await t.one("select count(*)::int as r from public.money_ledger where kind = 'balance_payment'")).toBe(1);
  });

  it("fee unknown at checkout: the charge event fills it in", async () => {
    const { id, bal } = await unpaid();
    await balanceEvent("evt_bal_1", bal.id, { charge_id: null, fee_cents: null });
    expect((await items(t, id))[0]).toMatchObject({ awaiting_fee: true, source_charge_id: null });
    await service(t, "select public.apply_stripe_money_event('evt_ch_bal', 'charge.succeeded', now(), $1)", [
      { id: "ch_bal_9", payment_intent: "pi_bal_1", fee_cents: 160 },
    ]);
    expect((await items(t, id))[0]).toMatchObject({ awaiting_fee: false, source_charge_id: "ch_bal_9", amount_cents: 4840 });
    expect((await moneyCheck(t, id)).ok).toBe(true);
  });
});

describe("offset from payouts", () => {
  async function renterEarns(status: string, cents = 6000) {
    const other = await book(t, { start: 9, end: 10 }); // any booking row to hang the renter's own item on
    await t.as("superuser");
    await t.db.query(
      `insert into public.owner_transfers (booking_id, owner_id, kind, source_part, gross_cents, amount_cents, status, eligible_at)
       values ($1, $2, 'waiver', 'main', $3, $3, $4, now())`,
      [other, RENTER, cents, status],
    );
  }
  const mine = async () => {
    await t.as("authenticated", RENTER);
    const r = await t.one<{ items: Array<{ id: string; canOffset: boolean }>; totalCents: number }>("select public.my_balances() as r");
    await t.as("superuser");
    return r;
  };

  it("not offered without scheduled or accruing earnings (pending doesn't count)", async () => {
    await renterEarns("pending");
    const { bal } = await unpaid();
    expect((await mine()).items[0]).toMatchObject({ canOffset: false });
    await t.as("authenticated", RENTER);
    await t.fails("select public.offset_renter_balance($1)", /offset_unavailable/, [bal.id]);
  });

  it("offset: deduction on the renter's payouts, item to the original owner, block lifted", async () => {
    await renterEarns("scheduled");
    const { id, bal } = await unpaid();
    expect(await mine()).toMatchObject({ totalCents: 5000, items: [expect.objectContaining({ canOffset: true })] });
    await t.as("authenticated", OWNER);
    await t.fails("select public.offset_renter_balance($1)", /balance_not_found/, [bal.id]);
    await t.as("authenticated", RENTER);
    expect(await t.one("select public.offset_renter_balance($1) as r", [bal.id])).toMatchObject({ status: "offset", amountCents: 5000 });
    await t.as("superuser");
    expect(await t.one("select to_jsonb(d) as r from public.owner_deductions d where owner_id = $1", [RENTER])).toMatchObject({
      kind: "renter_balance_offset",
      amount_cents: 5000,
      status: "open",
    });
    expect(await ownerItemFor(OWNER, "balance_paid")).toMatchObject({ booking_id: id, source_charge_id: null, amount_cents: 5000 });
    expect((await mine()).totalCents).toBe(0);
    await t.as("authenticated", RENTER);
    await t.fails("select public.offset_renter_balance($1)", /balance_settled/, [bal.id]);
    await t.as("superuser");
    expect(
      await t.one("select count(*)::int as r from public.notifications where user_id = $1 and type = 'owner_deduction'", [RENTER]),
    ).toBe(1);
    // A late Checkout payment of an offset balance is flagged, not applied.
    expect((await balanceEvent("evt_bal_late", bal.id)).outcome).toBe("flagged");
  });
});

describe("9c fixes", () => {
  it("no retry until the previous attempt is recorded; a stale claim re-sends the same key", async () => {
    await t.db.query("update public.platform_config set offsession_max_attempts = 3");
    await lateCharge();
    const [c] = await service<Claim[]>(t, "select public.claim_offsession_charges(10) as r");
    expect(c!.idempotencyKey).toBe(`charge:${c!.chargeId}:1`);
    expect(await service(t, "select public.claim_offsession_charges(10) as r")).toEqual([]);
    await t.db.query("update public.booking_charges set claimed_at = now() - interval '11 minutes' where id = $1", [c!.chargeId]);
    const [again] = await service<Claim[]>(t, "select public.claim_offsession_charges(10) as r");
    expect(again!.idempotencyKey).toBe(`charge:${c!.chargeId}:1`);
    await service(t, "select public.record_offsession_result($1, 'failed', 'pi_off_x', null, null, 'card_declined')", [c!.chargeId]);
    await t.db.query("update public.booking_charges set next_attempt_at = now() - interval '1 minute' where id = $1", [c!.chargeId]);
    const [next] = await service<Claim[]>(t, "select public.claim_offsession_charges(10) as r");
    expect(next!.idempotencyKey).toBe(`charge:${c!.chargeId}:2`);
  });

  it("waiting on the bank past fee_action_hours: balance opens and the intent is returned to cancel", async () => {
    const id = await lateCharge();
    const [c] = await service<Claim[]>(t, "select public.claim_offsession_charges(10) as r");
    await service(t, "select public.record_offsession_result($1, 'requires_action', 'pi_act_1', null, null, 'authentication_required')", [c!.chargeId]);
    expect(await service(t, "select public.expire_fee_actions(10) as r")).toEqual([]);
    await t.db.query("update public.booking_charges set action_due_at = now() - interval '1 minute' where id = $1", [c!.chargeId]);
    expect(await service(t, "select public.expire_fee_actions(10) as r")).toEqual([
      { chargeId: c!.chargeId, bookingId: id, paymentIntentId: "pi_act_1" },
    ]);
    expect(await t.one("select status as r from public.renter_balances where booking_id = $1", [id])).toBe("open");
    // The renter confirmed at the deadline after all: the charge pays the balance.
    expect(
      await service(t, "select public.apply_stripe_money_event('evt_pi_late', 'payment_intent.succeeded', now(), $1) ->> 'outcome' as r", [
        { id: "pi_act_1", latest_charge: "ch_act_1", amount_received: 5000, metadata: {} },
      ]),
    ).toBe("succeeded");
    expect(await t.one("select status as r from public.renter_balances where booking_id = $1", [id])).toBe("paid");
    expect((await moneyCheck(t, id)).ok).toBe(true);
  });
});
