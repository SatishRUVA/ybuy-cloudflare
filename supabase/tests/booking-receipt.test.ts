// @vitest-environment node
import { book, buildSnapshot, confirm, isoDate, openDb, OTHER, OWNER, RENTER, slot, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); });
beforeEach(async () => { t = await openDb(snapshot); });
afterEach(async () => { await t.db.close(); });

it("allows only the renter to read the receipt", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  expect(await t.one<{ id: string }>("select public.booking_receipt($1) as r", [id])).toMatchObject({ id });
  for (const user of [OWNER, OTHER]) {
    await t.as("authenticated", user);
    expect(await t.one("select public.booking_receipt($1) as r", [id])).toBeNull();
  }
  await t.as("anon");
  await t.fails("select public.booking_receipt($1)", /permission denied/, [id]);
});

it("returns confirmed extensions, refunds once and balance payments without other ledger rows", async () => {
  const id = await book(t);
  await confirm(t, id, "pi_receipt");
  await t.as("superuser");
  await t.db.query("update public.booking_payments set card_last4 = '1234' where booking_id = $1", [id]);
  await t.db.query(`insert into public.booking_extensions
    (booking_id, original_end_date, new_end_date, pickup_slot_start, window_start, window_end,
     status, expires_at, rental_cents, service_fee_cents, total_cents, charge_class, idempotency_key, approval_required)
    values ($1, $2, $3, $4, $4, $4::timestamptz + interval '1 hour', 'confirmed', now() + interval '1 hour',
      25, 5, 30, 'waived', 'receipt-extension', false)`, [id, isoDate(5), isoDate(6), slot(6, 9)]);
  await t.db.query(`insert into public.booking_extensions
    (booking_id, original_end_date, new_end_date, pickup_slot_start, window_start, window_end,
     status, expires_at, rental_cents, service_fee_cents, total_cents, charge_class, idempotency_key, approval_required)
    values ($1, $2, $3, $4, $4, $4::timestamptz + interval '1 hour', 'pending', now() + interval '1 hour',
      100, 10, 110, 'charge', 'receipt-pending-extension', false)`, [id, isoDate(6), isoDate(7), slot(7, 9)]);
  const refund = await t.one<string>(`insert into public.payment_refunds
    (booking_id, payment_intent_id, amount_cents, reason, status)
    values ($1, 'pi_receipt', 200, 'test', 'pending') returning id as r`, [id]);
  await t.db.query("select public.payment_refund_succeeded(r, 're_receipt', 'system') from public.payment_refunds r where id = $1", [refund]);
  await t.db.query(`insert into public.payment_refunds (booking_id, payment_intent_id, amount_cents, reason, status)
    values ($1, 'pi_receipt', 50, 'pending-test', 'pending'), ($1, 'pi_receipt', 25, 'failed-test', 'failed')`, [id]);
  await t.db.query(`select public.ledger_write($1, $2, 'balance_payment', 'renter', 75, 'receipt-balance', 'system')`, [id, RENTER]);
  await t.as("authenticated", RENTER);
  const receipt = await t.one<{
    cardLast4: string; breakdown: { rentalCents: number }; extensions: unknown[];
    refunds: Array<{ id: string; amountCents: number; status: string }>; balancePayments: Array<{ amountCents: number }>;
  }>("select public.booking_receipt($1) as r", [id]);
  expect(receipt.cardLast4).toBe("1234");
  expect(receipt.breakdown.rentalCents).toBe(1000);
  expect(receipt.extensions).toEqual([expect.objectContaining({ rentalCents: 25, serviceFeeCents: 5, chargeClass: "waived" })]);
  expect(receipt.refunds).toEqual([
    expect.objectContaining({ id: refund, amountCents: 200, status: "created", kind: "booking" }),
    expect.objectContaining({ amountCents: 50, status: "pending", kind: "booking" }),
  ]);
  expect(receipt.balancePayments).toEqual([expect.objectContaining({ amountCents: 75 })]);
});

it("includes only paid charges and totals captured hold, card, balance and created refunds", async () => {
  const id = await book(t);
  await confirm(t, id, "pi_receipt_total");
  await t.as("superuser");
  const hold = await t.one<string>(`insert into public.booking_holds
    (booking_id, seq, amount_cents, status, capture_cents, captured_cents, payment_intent_id)
    values ($1, 1, 5000, 'captured', 1000, 1000, 'pi_receipt_hold') returning id as r`, [id]);
  await t.db.query(`insert into public.booking_holds (booking_id, seq, amount_cents, status)
    values ($1, 2, 8000, 'authorized')`, [id]);
  await t.db.query(`insert into public.booking_extensions
    (booking_id, original_end_date, new_end_date, pickup_slot_start, window_start, window_end,
     status, expires_at, rental_cents, service_fee_cents, total_cents, charge_class, idempotency_key, approval_required, paid_at)
    values ($1, $2, $3, $4, $4, $4::timestamptz + interval '1 hour', 'confirmed', now(),
      100, 10, 110, 'charge', 'receipt-paid-extension', false, now()),
     ($1, $3, $5, $6, $6, $6::timestamptz + interval '1 hour', 'confirmed', now(),
      50, 5, 55, 'waived', 'receipt-waived-extension', false, null)`,
  [id, isoDate(5), isoDate(6), slot(6, 9), isoDate(7), slot(7, 9)]);
  await t.db.query(`insert into public.booking_charges
    (booking_id, kind, amount_cents, from_hold_cents, off_session_cents, hold_id, payment_intent_id, status, settled_at, paid_at)
    values ($1, 'late_fee', 1500, 1000, 500, $2, 'pi_receipt_charge', 'succeeded', now(), now()),
           ($1, 'damage', 900, 0, 900, null, null, 'pending', now(), null)`, [id, hold]);
  await t.db.query(`insert into public.payment_refunds
    (booking_id, payment_intent_id, amount_cents, reason, status)
    values ($1, 'pi_receipt_total', 200, 'test', 'created'),
           ($1, 'pi_receipt_charge', 50, 'test-charge', 'pending'),
           ($1, 'pi_receipt_hold', 25, 'test-hold', 'pending'),
           ($1, 'pi_unknown', 10, 'test-other', 'pending')`, [id]);
  await t.db.query(`select public.ledger_write($1, $2, 'balance_payment', 'renter', 75, 'receipt-total-balance', 'system')`, [id, RENTER]);
  await t.as("authenticated", RENTER);
  const receipt = await t.one<{
    breakdown: { totalCents: number }; totalPaidCents: number;
    charges: Array<{ kind: string; amountCents: number; fromHoldCents: number; cardCents: number }>;
    refunds: Array<{ kind: string; status: string }>;
  }>("select public.booking_receipt($1) as r", [id]);
  expect(receipt.charges).toEqual([expect.objectContaining({
    kind: "late_fee", amountCents: 1500, fromHoldCents: 1000, cardCents: 500,
  })]);
  expect(receipt.refunds.map((r) => r.kind)).toEqual(expect.arrayContaining(["booking", "charge", "hold", "other"]));
  expect(receipt.totalPaidCents).toBe(receipt.breakdown.totalCents + 110 + 1500 + 75 - 200);
});

it("pairs a refunded unconfirmed extension payment and offsets it in total paid", async () => {
  const id = await book(t);
  await confirm(t, id, "pi_receipt_extension_booking");
  await t.as("superuser");
  const extension = await t.one<string>(`insert into public.booking_extensions
    (booking_id, original_end_date, new_end_date, pickup_slot_start, window_start, window_end,
     status, expires_at, rental_cents, service_fee_cents, total_cents, charge_class, idempotency_key, approval_required,
     payment_intent_id)
    values ($1, $2, $3, $4, $4, $4::timestamptz + interval '1 hour', 'released', now(),
      100, 10, 110, 'charge', 'receipt-refunded-extension', false, 'pi_receipt_extension')
    returning id as r`, [id, isoDate(5), isoDate(6), slot(6, 9)]);
  const refund = await t.one<string>(`insert into public.payment_refunds
    (booking_id, payment_intent_id, amount_cents, owner_cents, reason, status, extension_id)
    values ($1, 'pi_receipt_extension', 120, 0, 'extension_unconfirmed', 'created', $2) returning id as r`, [id, extension]);
  await t.db.query("update public.booking_extensions set refund_id = $1 where id = $2", [refund, extension]);
  await t.as("authenticated", RENTER);
  const receipt = await t.one<{
    breakdown: { totalCents: number }; totalPaidCents: number;
    unconfirmedExtensionPayments: unknown[]; refunds: unknown[];
  }>("select public.booking_receipt($1) as r", [id]);
  expect(receipt.unconfirmedExtensionPayments).toEqual([{ id: extension, refundId: refund, amountCents: 120 }]);
  expect(receipt.refunds).toEqual([expect.objectContaining({
    id: refund, amountCents: 120, status: "created", kind: "extension", unconfirmedExtension: true,
  })]);
  expect(receipt.totalPaidCents).toBe(receipt.breakdown.totalCents);
});

it("reports whether a refundable hold was captured", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  expect(await t.one<{ holdCaptured: boolean }>("select public.booking_receipt($1) as r", [id]))
    .toMatchObject({ holdCaptured: false });
  await t.as("superuser");
  await t.db.query(`insert into public.booking_holds (booking_id, seq, amount_cents, status)
    values ($1, 1, 5000, 'captured')`, [id]);
  await t.as("authenticated", RENTER);
  expect(await t.one<{ holdCaptured: boolean }>("select public.booking_receipt($1) as r", [id]))
    .toMatchObject({ holdCaptured: true });
});
