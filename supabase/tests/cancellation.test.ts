// @vitest-environment node
import { AMOUNTS, OTHER, OWNER, RENTER, buildSnapshot, book, confirm, openDb, slot, type Db } from "./helpers/handoff-db";

/** Phase 9b: paid cancellations (renter tiers, owner full refund), refunds and side effects. */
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

type Terms = { tier: string; refundCents: number; ownerCents: number; parts: Record<string, number>; nextTierAt: string | null };

async function paid(opts: { start?: number } = {}) {
  const id = await book(t, { start: opts.start ?? 5, end: (opts.start ?? 5) + 2 });
  await confirm(t, id);
  return id;
}

/** Terms as if the server committed `hoursBefore` hours before pickup. */
const termsAt = async (id: string, by: "renter" | "owner", hoursBefore: number) => {
  await t.as("superuser");
  return t.one<Terms>(
    `select public.booking_cancel_terms(b, $2, public.booking_pickup_at(b) - make_interval(secs => $3)) as r
       from public.bookings b where b.id = $1`,
    [id, by, Math.round(hoursBefore * 3600)],
  );
};

const cancel = async (id: string, who: string, tier: string, reason: string | null = null) => {
  await t.as("authenticated", who);
  return t.one<{ status: string; tier: string; refundCents: number }>(
    "select public.booking_cancel_paid($1, $2, $3) as r",
    [id, reason, tier],
  );
};

it("tier boundaries: 48h full, 48h-1s partial, 24h partial, 24h-1s late, 0 late", async () => {
  const id = await paid();
  expect((await termsAt(id, "renter", 48)).tier).toBe("full");
  expect((await termsAt(id, "renter", 48 - 1 / 3600)).tier).toBe("partial");
  expect((await termsAt(id, "renter", 24)).tier).toBe("partial");
  expect((await termsAt(id, "renter", 24 - 1 / 3600)).tier).toBe("late");
  expect((await termsAt(id, "renter", 0)).tier).toBe("late");
});

it("refund parts per tier: service fee kept, 50% rental half-up in tier 2, tax on refunded parts", async () => {
  const id = await paid();
  await t.as("superuser");
  await t.db.query("update public.platform_config set cancel_partial_rental_refund_bps = 3333");
  const full = await termsAt(id, "renter", 72);
  expect(full.parts).toMatchObject({ rental: 1000, service_fee: 0, protection: 100 });
  expect(full.ownerCents).toBe(1000);
  const partial = await termsAt(id, "renter", 30);
  expect(partial.parts.rental).toBe(333); // 33.33% of 1000 = 333.3 → 333
  expect(partial.nextTierAt).not.toBeNull();
  const late = await termsAt(id, "renter", 1);
  expect(late.parts).toMatchObject({ rental: 0, service_fee: 0, protection: 100 });
  expect(late.nextTierAt).toBeNull();
  // Tax follows the refunded parts only and never exceeds the tax paid.
  expect(late.parts.tax).toBeLessThan(full.parts.tax!);
  expect(full.parts.tax!).toBeLessThanOrEqual(AMOUNTS.taxCents);
});

it("tier 2 (24-48h): 50% of the rental back plus protection, service fee kept, tax only on refunded parts", async () => {
  const id = await paid();
  const full = await termsAt(id, "renter", 72);
  const partial = await termsAt(id, "renter", 30);
  const late = await termsAt(id, "renter", 1);
  expect(partial.tier).toBe("partial");
  expect(partial.parts).toMatchObject({ rental: 500, service_fee: 0, protection: 100 });
  expect(partial.ownerCents).toBe(500);
  expect(partial.parts.tax!).toBeGreaterThan(late.parts.tax!);
  expect(partial.parts.tax!).toBeLessThan(full.parts.tax!);
});

it("late tier: outbound delivery is kept once the owner tapped On my way, refunded otherwise", async () => {
  const id = await paid();
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query(
    "update public.bookings set handoff = 'delivery', delivery_cents = 600, total_cents = total_cents + 600 where id = $1",
    [id],
  );
  await t.db.query(
    `update public.booking_extras set delivery_type = 'both_ways', delivery_street = '1 Main St',
       delivery_postal_code = '68132' where booking_id = $1`,
    [id],
  );
  await t.db.query("update public.booking_payments set amount_cents = amount_cents + 600, owner_share_cents = owner_share_cents + 600 where booking_id = $1", [id]);
  await t.db.exec("set session_replication_role = origin");
  expect((await termsAt(id, "renter", 1)).parts.delivery).toBe(600);
  await t.as("superuser");
  await t.db.query(
    "update public.booking_legs set mode = 'delivery', status = 'en_route', on_my_way_at = now() where booking_id = $1 and leg = 'pickup'",
    [id],
  );
  expect((await termsAt(id, "renter", 1)).parts.delivery).toBe(300); // return leg only
});

it("owner cancel refunds everything", async () => {
  const id = await paid();
  const terms = await termsAt(id, "owner", 1);
  expect(terms.tier).toBe("owner");
  expect(terms.refundCents).toBe(AMOUNTS.totalCents);
  const r = await cancel(id, OWNER, "owner", "Tent is damaged");
  expect(r).toMatchObject({ status: "cancelled", tier: "owner", refundCents: AMOUNTS.totalCents });
  await t.as("superuser");
  expect(await t.one("select status as r from public.booking_payments where booking_id = $1", [id])).toBe("refund_pending");
});

it("a stale tier is refused with tier_changed", async () => {
  const id = await paid();
  await t.as("authenticated", RENTER);
  await t.fails("select public.booking_cancel_paid($1, null, 'late')", /tier_changed/, [id]);
});

it("non-parties are refused and renters can't cancel after pickup", async () => {
  const id = await paid();
  await t.as("authenticated", OTHER);
  await t.fails("select public.booking_cancel_paid($1, null, 'full')", /booking_not_found/, [id]);
  await t.as("authenticated", OTHER);
  await t.fails("select public.booking_cancel_quote($1)", /booking_not_found/, [id]);
  await t.as("superuser");
  await t.db.query(
    "update public.booking_legs set status = 'completed', completed_at = now(), completed_via = 'fallback' where booking_id = $1 and leg = 'pickup'",
    [id],
  );
  await t.as("authenticated", RENTER);
  await t.fails("select public.booking_cancel_paid($1, null, 'full')", /not_cancellable/, [id]);
});

it("double cancel gives one refund; stock, slots and hold are freed", async () => {
  const id = await paid();
  await t.as("superuser");
  await t.db.query(
    "insert into public.booking_holds (booking_id, seq, payment_intent_id, amount_cents, status) values ($1, 1, 'pi_h', 1500, 'authorized')",
    [id],
  );
  const units = await t.one<number>(
    "select public.listing_units_available(b.listing_id, b.start_date, b.end_date) as r from public.bookings b where b.id = $1",
    [id],
  );
  await cancel(id, RENTER, "full");
  await t.as("authenticated", RENTER);
  await t.fails("select public.booking_cancel_paid($1, null, 'full')", /already_cancelled/, [id]);
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.payment_refunds where booking_id = $1", [id])).toBe(1);
  expect(
    await t.one<number>(
      "select public.listing_units_available(b.listing_id, b.start_date, b.end_date) as r from public.bookings b where b.id = $1",
      [id],
    ),
  ).toBe(units + 1);
  expect(await t.one<boolean>("select cancel_due as r from public.booking_holds where booking_id = $1", [id])).toBe(true);
  // The pickup slot is free again for another booking.
  const again = await book(t, { start: 5, end: 7, pickup: slot(5, 9) });
  expect(again).toBeTruthy();
});

it("renter full cancel: no owner share; partial: owner keeps the rest as a scheduled item", async () => {
  const a = await paid();
  await cancel(a, RENTER, "full");
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.owner_transfers where booking_id = $1", [a])).toBe(0);

  // Pickup is 15-39h away depending on the time of day; widen the partial window so "now" is
  // always the late tier (the test used to fail before 09:00 UTC, when it was really tier 2).
  await t.db.query("update public.platform_config set cancel_partial_refund_hours = 47, cancel_full_refund_hours = 48");
  const b = await paid({ start: 1 });
  await t.as("authenticated", RENTER);
  const q = await t.one<{ tier: string; ownerFeeCents?: number }>("select public.booking_cancel_quote($1) as r", [b]);
  expect(q.ownerFeeCents).toBeUndefined();
  expect(q.tier).toBe("late");
  await cancel(b, RENTER, q.tier);
  await t.as("superuser");
  expect(await t.one<number>("select gross_cents as r from public.owner_transfers where booking_id = $1", [b])).toBe(1000);
});

it("renters cannot cancel auction bookings", async () => {
  const id = await paid();
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query(
    `insert into public.auctions (id, listing_id, owner_id, starts_at, ends_at, original_ends_at, pickup_cutoff,
                                  start_date, end_date, quantity, starting_price_cents, status)
     values ('80000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', $1, now() - interval '2 days',
             now() - interval '1 day', now() - interval '1 day', now() + interval '4 days',
             current_date + 5, current_date + 7, 1, 100, 'sold')`,
    [OWNER],
  );
  await t.db.query(
    `insert into public.bids (id, auction_id, bidder_id, amount_cents) values
       ('81000000-0000-4000-8000-000000000001', '80000000-0000-4000-8000-000000000001', $1, 500)`,
    [RENTER],
  );
  await t.db.query(
    `insert into public.auction_offers (auction_id, bid_id, bidder_id, rank, daily_rate_cents, booking_id, expires_at, status)
     values ('80000000-0000-4000-8000-000000000001', '81000000-0000-4000-8000-000000000001', $2, 1, 500, $1, now() + interval '1 day', 'paid')`,
    [id, RENTER],
  );
  await t.db.exec("set session_replication_role = origin");
  await t.as("authenticated", RENTER);
  await t.fails("select public.booking_cancel_paid($1, null, 'full')", /auction_not_cancellable/, [id]);
});
