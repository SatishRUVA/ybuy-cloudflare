// @vitest-environment node
import { LISTING, RENTER, buildSnapshot, book, isoDate, openDb, type Db } from "./helpers/handoff-db";

/** Phase 9b: hold tiers and pricing config read by get_quote_inputs; bookings keep their snapshot. */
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

type Inputs = { itemValueCents: number; config: { holdAmountCents: number; serviceFeeMinCents: number } };
const inputs = async () => {
  await t.as("authenticated", RENTER);
  const r = await t.one<Inputs>("select public.get_quote_inputs($1, $2::date, $3::date) as r", [
    LISTING,
    isoDate(3),
    isoDate(4),
  ]);
  await t.as("superuser");
  return r;
};
const value = (cents: number) =>
  t.db.query("update public.listings set item_value_cents = $2 where id = $1", [LISTING, cents]);

it("flat default: one tier, any value gives 1500; minimum service fee 150", async () => {
  expect((await t.db.query("select * from public.hold_amount_tiers")).rows).toEqual([
    { min_item_value_cents: 0, hold_cents: 1500 },
  ]);
  expect((await inputs()).config).toMatchObject({ holdAmountCents: 1500, serviceFeeMinCents: 150 });
});

it("hold tier boundaries: the highest tier at or below the item value", async () => {
  await t.db.query("insert into public.hold_amount_tiers values (50000, 5000), (100000, 10000)");
  await value(49999);
  expect((await inputs()).config.holdAmountCents).toBe(1500);
  await value(50000);
  expect((await inputs()).config.holdAmountCents).toBe(5000);
  await value(100000);
  const r = await inputs();
  expect(r.config.holdAmountCents).toBe(10000);
  expect(r.itemValueCents).toBe(100000);
});

it("existing bookings keep their hold and fees when config changes", async () => {
  const id = await book(t);
  await t.db.query("update public.hold_amount_tiers set hold_cents = 9999");
  await t.db.query("update public.platform_config set service_fee_min_cents = 9999");
  expect(
    await t.one(
      "select jsonb_build_object('hold', hold_cents, 'fee', service_fee_cents) as r from public.bookings where id = $1",
      [id],
    ),
  ).toEqual({ hold: 5000, fee: 100 });
});

it("anyone can read the hold tiers; clients cannot change them", async () => {
  await t.as("authenticated", RENTER);
  expect((await t.db.query("select * from public.hold_amount_tiers")).rows).toHaveLength(1);
  await t.fails("update public.hold_amount_tiers set hold_cents = 1", /permission denied/);
});
