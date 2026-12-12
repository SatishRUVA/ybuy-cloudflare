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
    expect.objectContaining({ id: refund, amountCents: 200, status: "created" }),
    expect.objectContaining({ amountCents: 50, status: "pending" }),
  ]);
  expect(receipt.balancePayments).toEqual([expect.objectContaining({ amountCents: 75 })]);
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
