// @vitest-environment node
import { buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { captureHold, charges, complete, hold, items, returnedBooking, service } from "./helpers/charges-db";
import { claim, moneyCheck, payoutsOn } from "./helpers/money-db";

/**
 * Phase 9c: late fee on return, settlement (hold captured once, the rest off-session), the
 * Stripe fee payer, owner items from the collecting charge, and the money check.
 * Booking: rental 1000 over 2 days (daily rate 500), hold 5000, grace 60 minutes.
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

const lateFee = async (id: string) => (await charges(t, id)).find((c) => c.kind === "late_fee") ?? null;

describe("late fee", () => {
  it("none within the grace period; one started day just after it; two after 24h more", async () => {
    expect(await lateFee(await returnedBooking(t, { lateMinutes: 59 }))).toBeNull();
    expect(await lateFee(await returnedBooking(t, { lateMinutes: 61, start: 6 }))).toMatchObject({
      amount_cents: 500,
      meta: expect.objectContaining({ lateDays: 1, perDayCents: 500 }),
    });
    expect((await lateFee(await returnedBooking(t, { lateMinutes: 60 + 24 * 60 + 1, start: 9 })))?.amount_cents).toBe(1000);
  });

  it("rate in bps of the daily rate, half up, and capped at late_fee_max_days", async () => {
    await t.db.query("update public.platform_config set late_fee_daily_rate_bps = 3333, late_fee_max_days = 2");
    const fee = await lateFee(await returnedBooking(t, { lateMinutes: 60 + 5 * 24 * 60 }));
    // 500 x 33.33% = 166.65 -> 167 per day, 2 days (capped)
    expect(fee).toMatchObject({ amount_cents: 334, meta: expect.objectContaining({ lateDays: 2, capped: true }) });
  });

  it("zero when the owner missed the return or an early return was recorded", async () => {
    expect(await lateFee(await returnedBooking(t, { lateMinutes: 600, ownerMissed: true }))).toBeNull();
    await t.as("superuser");
    const id = await returnedBooking(t, { lateMinutes: 0, start: 6 });
    await t.db.query(
      "insert into public.early_returns (booking_id, requested_by) select id, renter_id from public.bookings where id = $1",
      [id],
    );
    expect(
      await t.one("select public.booking_compute_late_fee(b) ->> 'zeroReason' as r from public.bookings b where b.id = $1", [id]),
    ).toBe("early_return");
  });
});

describe("settlement", () => {
  it("no fee: the hold is released on completion", async () => {
    const id = await returnedBooking(t);
    await complete(t, id);
    expect(await hold(t, id)).toMatchObject({ status: "released", cancel_due: true, capture_cents: null });
  });

  it("fee below the hold: captured once (key capture:<hold>), owner pays Stripe's fee, money adds up", async () => {
    await payoutsOn(t);
    const id = await returnedBooking(t, { lateMinutes: 61 });
    await complete(t, id);
    expect(await hold(t, id)).toMatchObject({ status: "authorized", capture_cents: 500 });
    const cap = await captureHold(t, id, 30);
    expect(cap?.claim).toMatchObject({ amountCents: 500, idempotencyKey: `capture:${(await hold(t, id)).id}` });
    expect(await hold(t, id)).toMatchObject({ status: "captured", captured_cents: 500, capture_fee_cents: 30 });
    expect(await lateFee(id)).toMatchObject({ status: "captured", from_hold_cents: 500, off_session_cents: 0 });
    expect(await items(t, id)).toEqual([
      expect.objectContaining({ kind: "late_fee", source_part: "hold", gross_cents: 500, stripe_fee_cents: 30, amount_cents: 470, status: "scheduled" }),
    ]);
    expect((await moneyCheck(t, id)).ok).toBe(true);
    // Captured once: nothing left to claim; a repeated result is a no-op.
    expect(await captureHold(t, id)).toBeNull();
  });

  it("platform pays Stripe's fee when hold_capture_fee_payer = platform", async () => {
    await t.db.query("update public.platform_config set hold_capture_fee_payer = 'platform'");
    const id = await returnedBooking(t, { lateMinutes: 61 });
    await complete(t, id);
    await captureHold(t, id, 30);
    expect(await items(t, id)).toEqual([expect.objectContaining({ stripe_fee_cents: 0, amount_cents: 500, awaiting_fee: false })]);
    expect((await moneyCheck(t, id)).ok).toBe(true);
  });

  it("fee unknown at capture: the item waits, then the charge.captured event fills it in", async () => {
    await payoutsOn(t);
    const id = await returnedBooking(t, { lateMinutes: 61 });
    await complete(t, id);
    await captureHold(t, id, null);
    expect(await items(t, id)).toEqual([expect.objectContaining({ awaiting_fee: true, amount_cents: 500 })]);
    expect((await claim(t)).filter((c) => c.amountCents === 500)).toEqual([]);
    const h = await hold(t, id);
    await service(t, "select public.apply_stripe_money_event('evt_cap_1', 'charge.captured', now(), $1) as r", [
      { id: h.capture_charge_id, payment_intent: h.payment_intent_id, fee_cents: 45 },
    ]);
    expect(await items(t, id)).toEqual([expect.objectContaining({ awaiting_fee: false, stripe_fee_cents: 45, amount_cents: 455 })]);
    expect((await moneyCheck(t, id)).ok).toBe(true);
  });

  it("fee equal to the hold: all of it from the hold, nothing off-session", async () => {
    await t.db.query("update public.platform_config set late_fee_daily_rate_bps = 100000");
    const id = await returnedBooking(t, { lateMinutes: 61 }); // 1 day x 5000 = the hold
    await complete(t, id);
    expect(await lateFee(id)).toMatchObject({ amount_cents: 5000, from_hold_cents: 5000, off_session_cents: 0 });
  });

  it("remainder: off-session waits for the capture, retries with a new key, then moves to balance", async () => {
    await t.db.query("update public.platform_config set late_fee_daily_rate_bps = 100000, offsession_max_attempts = 2");
    const id = await returnedBooking(t, { lateMinutes: 60 + 24 * 60 + 1 }); // 2 days x 5000
    await complete(t, id);
    expect(await lateFee(id)).toMatchObject({ amount_cents: 10000, from_hold_cents: 5000, off_session_cents: 5000 });
    expect(await service(t, "select public.claim_offsession_charges(10) as r")).toEqual([]);
    await captureHold(t, id, 100);
    const [first] = await service<Array<{ chargeId: string; amountCents: number; idempotencyKey: string }>>(
      t,
      "select public.claim_offsession_charges(10) as r",
    );
    expect(first).toMatchObject({ amountCents: 5000, idempotencyKey: `charge:${first!.chargeId}:1` });
    expect(
      await service(t, "select public.record_offsession_result($1, 'failed', 'pi_off_1', null, null, 'card_declined') ->> 'outcome' as r", [first!.chargeId]),
    ).toBe("retry");
    await t.db.query("update public.booking_charges set next_attempt_at = now() - interval '1 minute' where id = $1", [first!.chargeId]);
    const [second] = await service<Array<{ idempotencyKey: string }>>(t, "select public.claim_offsession_charges(10) as r");
    expect(second!.idempotencyKey).toBe(`charge:${first!.chargeId}:2`);
    expect(
      await service(t, "select public.record_offsession_result($1, 'failed', 'pi_off_1', null, null, 'card_declined') ->> 'outcome' as r", [first!.chargeId]),
    ).toBe("moved_to_balance");
    expect(await lateFee(id)).toMatchObject({ status: "moved_to_balance" });
    expect((await moneyCheck(t, id)).ok).toBe(true);
  });

  it("requires_action, then the renter confirms: payment_intent.succeeded records the charge and the owner item", async () => {
    await t.db.query("update public.platform_config set late_fee_daily_rate_bps = 100000");
    const id = await returnedBooking(t, { lateMinutes: 60 + 24 * 60 + 1, hold: false });
    await complete(t, id);
    expect(await lateFee(id)).toMatchObject({ from_hold_cents: 0, off_session_cents: 10000 });
    const [c] = await service<Array<{ chargeId: string }>>(t, "select public.claim_offsession_charges(10) as r");
    await service(t, "select public.record_offsession_result($1, 'requires_action', 'pi_off_2', null, null, 'authentication_required')", [c!.chargeId]);
    expect(await lateFee(id)).toMatchObject({ status: "requires_action" });
    expect(
      await service(t, "select public.apply_stripe_money_event('evt_pi_ok', 'payment_intent.succeeded', now(), $1) ->> 'outcome' as r", [
        { id: "pi_off_2", latest_charge: "ch_off_2", amount_received: 10000, metadata: {} },
      ]),
    ).toBe("succeeded");
    await service(t, "select public.apply_stripe_money_event('evt_ch_ok', 'charge.succeeded', now(), $1)", [
      { id: "ch_off_2", payment_intent: "pi_off_2", fee_cents: 320 },
    ]);
    expect(await items(t, id)).toEqual([
      expect.objectContaining({ kind: "late_fee", source_part: "card", source_charge_id: "ch_off_2", gross_cents: 10000, stripe_fee_cents: 320 }),
    ]);
    expect((await moneyCheck(t, id)).ok).toBe(true);
  });

  it("a capture that keeps failing moves the hold part to the card", async () => {
    await t.db.query("update public.platform_config set hold_max_attempts = 1");
    const id = await returnedBooking(t, { lateMinutes: 61 });
    await complete(t, id);
    expect((await captureHold(t, id, null, false))?.res).toMatchObject({ outcome: "moved_to_card" });
    expect(await hold(t, id)).toMatchObject({ status: "released", cancel_due: true });
    expect(await lateFee(id)).toMatchObject({ from_hold_cents: 0, off_session_cents: 500 });
    expect(await service<unknown[]>(t, "select public.claim_offsession_charges(10) as r")).toHaveLength(1);
  });
});
