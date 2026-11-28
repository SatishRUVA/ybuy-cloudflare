// @vitest-environment node
import { AMOUNTS, RENTER, buildSnapshot, book, confirm, openDb, type Db } from "./helpers/handoff-db";

/**
 * Phase 11a: tier 2 (24-48 h before pickup) refunds for delivery and installation.
 * Rule under test (booking_cancel_terms): rental 50%, delivery and installation refunded in full,
 * protection in full, service fee kept, tax only on the refunded parts and never above tax paid.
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

type Terms = { tier: string; refundCents: number; ownerCents: number; parts: Record<string, number> };

/** Paid booking with $6 delivery (both ways) and $3 installation, pickup `hours` from now. */
async function extrasBooking(hours: number) {
  const id = await book(t, { start: 5, end: 7 });
  await confirm(t, id);
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query(
    `update public.bookings set handoff = 'delivery', delivery_cents = 600, installation_cents = 300,
       total_cents = total_cents + 900 where id = $1`,
    [id],
  );
  await t.db.query(
    `update public.booking_extras set delivery_type = 'both_ways', installation = true,
       delivery_street = '1 Main St', delivery_postal_code = '68132' where booking_id = $1`,
    [id],
  );
  await t.db.query(
    `update public.booking_payments set amount_cents = amount_cents + 900, owner_share_cents = owner_share_cents + 900
      where booking_id = $1`,
    [id],
  );
  await t.db.query(
    `update public.booking_legs set window_start = now() + $2::numeric * interval '1 hour',
       window_end = now() + ($2::numeric + 1) * interval '1 hour' where booking_id = $1 and leg = 'pickup'`,
    [id, hours],
  );
  await t.db.exec("set session_replication_role = origin");
  return id;
}

const quote = async (id: string) => {
  await t.as("authenticated", RENTER);
  return t.one<Terms>("select public.booking_cancel_quote($1) as r", [id]);
};

it("tier 2 refunds delivery, installation and protection in full, half the rental, no service fee", async () => {
  const id = await extrasBooking(30);
  const q = await quote(id);
  expect(q.tier).toBe("partial");
  expect(q.parts).toMatchObject({ rental: 500, service_fee: 0, delivery: 600, installation: 300, protection: 100 });
  const sum = q.parts.rental! + q.parts.delivery! + q.parts.installation! + q.parts.protection! + q.parts.tax!;
  expect(q.refundCents).toBe(sum);
  // The tax refunded can never exceed the tax paid.
  expect(q.parts.tax!).toBeLessThanOrEqual(AMOUNTS.taxCents);
});

it("tier 2 keeps nothing of delivery even if the owner is already on the way", async () => {
  const id = await extrasBooking(30);
  await t.as("superuser");
  await t.db.query(
    "update public.booking_legs set mode = 'delivery', status = 'en_route', on_my_way_at = now() where booking_id = $1 and leg = 'pickup'",
    [id],
  );
  expect((await quote(id)).parts.delivery).toBe(600);
});

it("cancelling in tier 2 records one refund equal to the quote", async () => {
  const id = await extrasBooking(30);
  const q = await quote(id);
  await t.as("authenticated", RENTER);
  const r = await t.one<{ status: string; tier: string; refundCents: number }>(
    "select public.booking_cancel_paid($1, null, $2) as r",
    [id, q.tier],
  );
  expect(r).toMatchObject({ status: "cancelled", tier: "partial", refundCents: q.refundCents });
  await t.as("superuser");
  const refunded = await t.one<number>(
    "select coalesce(sum(amount_cents), 0)::int as r from public.payment_refunds where booking_id = $1",
    [id],
  );
  expect(refunded).toBe(q.refundCents);
});

it("the boundary just under 24 h moves to the late tier, where installation is still refunded but the rental is not", async () => {
  const id = await extrasBooking(23.9);
  const q = await quote(id);
  expect(q.tier).toBe("late");
  expect(q.parts).toMatchObject({ rental: 0, installation: 300, protection: 100 });
});
