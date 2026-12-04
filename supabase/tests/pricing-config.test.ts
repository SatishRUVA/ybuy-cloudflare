// @vitest-environment node
import { LISTING, RENTER, buildSnapshot, book, isoDate, openDb, type Db } from "./helpers/handoff-db";

/** Phase 9b/12g: the refundable hold (hold_bps of the declared item value, per unit) and the rest of
 * the pricing config read by get_quote_inputs; bookings keep their snapshot. */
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

type Inputs = {
  itemValueCents: number;
  config: {
    holdAmountCents: number;
    serviceFeeMinCents: number;
    cancelFullRefundHours: number;
    holdLeadHours: number;
  };
};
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
const holdBps = (bps: number) =>
  t.db.query("update public.platform_config set hold_bps = $1", [bps]);

it("hold: 30% of the item value by default, rounded half up; minimum service fee 150", async () => {
  await value(20000);
  expect((await inputs()).config).toMatchObject({ holdAmountCents: 6000, serviceFeeMinCents: 150 });
  await value(3333); // 999.9 → 1000
  expect((await inputs()).config.holdAmountCents).toBe(1000);
  await value(0);
  expect((await inputs()).config.holdAmountCents).toBe(0);
});

it("exposes cancellation and hold timing from platform_config", async () => {
  await t.db.query(
    "update public.platform_config set cancel_full_refund_hours = 72, hold_lead_hours = 12",
  );
  expect((await inputs()).config).toMatchObject({ cancelFullRefundHours: 72, holdLeadHours: 12 });
});

it("hold follows platform_config.hold_bps", async () => {
  await value(20000);
  await holdBps(5000);
  expect((await inputs()).config.holdAmountCents).toBe(10000);
  await holdBps(0);
  expect((await inputs()).config.holdAmountCents).toBe(0);
});

it("existing bookings keep their hold and fees when config changes", async () => {
  const id = await book(t);
  await holdBps(9999);
  await t.db.query("update public.platform_config set service_fee_min_cents = 9999");
  expect(
    await t.one(
      "select jsonb_build_object('hold', hold_cents, 'fee', service_fee_cents) as r from public.bookings where id = $1",
      [id],
    ),
  ).toEqual({ hold: 5000, fee: 100 });
});
