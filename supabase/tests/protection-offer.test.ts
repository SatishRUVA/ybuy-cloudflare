// @vitest-environment node
import { LISTING, RENTER, buildSnapshot, book, isoDate, openDb, slot, type Db } from "./helpers/handoff-db";

/** Phase 9b: protection availability, and item value / protection terms snapshotted on bookings. */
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

const avail = (cents: number) => t.one<boolean>("select public.protection_available($1) as r", [cents]);

it("item value = deductible: not available; deductible + 1: available; the kill switch hides it", async () => {
  expect(await avail(5000)).toBe(false);
  expect(await avail(5001)).toBe(true);
  await t.db.query("update public.platform_config set protection_offered = false");
  expect(await avail(100000)).toBe(false);
});

it("bookings snapshot the item value and the protection terms they were sold with", async () => {
  await t.db.query("update public.listings set item_value_cents = 20000 where id = $1", [LISTING]);
  const id = await book(t);
  await t.db.query(
    "update public.platform_config set damage_waiver_deductible_cents = 1, protection_coverage_cents = 1, protection_offered = false",
  );
  await t.db.query("update public.listings set item_value_cents = 1 where id = $1", [LISTING]);
  expect(
    await t.one(
      "select jsonb_build_object('v', item_value_cents, 'p', protection_terms) as r from public.bookings where id = $1",
      [id],
    ),
  ).toEqual({
    v: 20000,
    p: { priceCents: 100, pricingMode: "rental_bps", deductibleCents: 5000, coverageCents: 15000 },
  });
});

it("snapshots cannot change after booking", async () => {
  const id = await book(t);
  await t.fails("update public.bookings set item_value_cents = 1 where id = $1", /cannot change/, [id]);
  await t.fails("update public.bookings set protection_terms = '{}' where id = $1", /cannot change/, [id]);
});

it("an unprotected booking has no protection terms", async () => {
  await t.as("service_role");
  const amounts = {
    rentalCents: 500, discountCents: 0, serviceFeeCents: 150, deliveryCents: 0, installationCents: 0,
    protectionCents: 0, taxCents: 0, totalCents: 650, holdCents: 1500,
  };
  const r = await t.one<{ id: string }>(
    `select public.create_booking(renter => $2, target => $1, start_date => $3::date, end_date => $4::date,
       quantity => 1, handoff => 'pickup', amounts => $5::jsonb, quote => '{}'::jsonb,
       pickup_window => $6::timestamptz, return_window => $7::timestamptz,
       protection => false, installation => false, delivery_type => null, delivery_street => null,
       delivery_unit => null, delivery_postal_code => null, drop_off_slot => null, return_slot => null,
       p_pricing_inputs => '{"dailyRateCents":500,"discountTiers":[]}'::jsonb) as r`,
    [LISTING, RENTER, isoDate(3), isoDate(4), JSON.stringify(amounts), slot(3, 9), slot(4, 10)],
  );
  await t.as("superuser");
  expect(await t.one("select protection_terms as r from public.bookings where id = $1", [r.id])).toBeNull();
});

describe("the database refuses protection the quote wouldn't offer (9c fix)", () => {
  it("item value at the deductible: create_booking raises protection_unavailable; one cent above books", async () => {
    await t.db.query("update public.listings set item_value_cents = 5000 where id = $1", [LISTING]);
    await expect(book(t)).rejects.toThrow(/protection_unavailable/);
    await t.as("superuser");
    await t.db.query("update public.listings set item_value_cents = 5001 where id = $1", [LISTING]);
    expect(await book(t)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("kill switch off: refused with protection, allowed without", async () => {
    await t.db.query("update public.platform_config set protection_offered = false");
    await expect(book(t)).rejects.toThrow(/protection_unavailable/);
    await t.as("superuser");
    expect(await book(t, { amounts: { protectionCents: 0, totalCents: 1177 } })).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("existing protected bookings are untouched when the switch is flipped later", async () => {
    const id = await book(t);
    await t.as("superuser");
    await t.db.query("update public.platform_config set protection_offered = false");
    await t.db.query("update public.bookings set status = 'cancelled' where id = $1", [id]);
    expect(await t.one("select protection_cents as r from public.bookings where id = $1", [id])).toBe(100);
  });
});
