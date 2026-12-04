// @vitest-environment node
import { buildSnapshot, book, confirm, migrateFrom, openDb, type Db } from "./helpers/handoff-db";

/**
 * Phase 9b: refund rows queued before the 9a migration keep the Stripe idempotency key they were
 * (maybe) already sent with, refund:<payment intent>. Only rows created after it use refund:<row id>.
 */
const NINE_A = "20261207120000_payouts_ledger.sql";
let t: Db;
beforeAll(async () => {
  t = await openDb(await buildSnapshot({ before: NINE_A }));
});
afterAll(async () => {
  await t.db.close();
});

type Candidate = { refundId: string; stripeKey: string; paymentIntentId: string };

// This test applies every later migration inside the test; parallel PGlite suites can exceed 5s.
it("keeps refund:<payment intent> for pre-9a rows and uses refund:<row id> for new ones", async () => {
  const legacy = await book(t);
  await confirm(t, legacy, "pi_legacy");
  // Phase 4b shape: one refund row per payment intent, not yet confirmed by Stripe.
  await t.db.query(
    `insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason)
     values ('pi_legacy', $1, 500, 'owner_no_show')`,
    [legacy],
  );

  await t.as("superuser");
  await migrateFrom(t.db, NINE_A);

  const fresh = await book(t, { start: 6, end: 7 });
  await confirm(t, fresh, "pi_fresh");
  await t.db.query("select public.booking_queue_refund(b, 300, 'owner_no_show', false) from public.bookings b where b.id = $1", [fresh]);

  await t.as("service_role");
  const c = await t.one<{ refunds: Candidate[] }>("select public.payment_reconcile_candidates(50) as r");
  const byPi = Object.fromEntries(c.refunds.map((r) => [r.paymentIntentId, r]));
  expect(byPi.pi_legacy!.stripeKey).toBe("refund:pi_legacy");
  expect(byPi.pi_fresh!.stripeKey).toBe(`refund:${byPi.pi_fresh!.refundId}`);

  // Sending the legacy row later still works by row id and does not change its key.
  await t.db.query("select public.record_refund_result_by_id($1, 're_legacy', true)", [byPi.pi_legacy!.refundId]);
  await t.as("superuser");
  expect(
    await t.one<string>("select stripe_key as r from public.payment_refunds where payment_intent_id = 'pi_legacy'"),
  ).toBe("refund:pi_legacy");
}, 30_000);
