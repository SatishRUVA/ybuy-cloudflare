// @vitest-environment node
import { buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { claim, completedBooking, deduction, item, payoutsOn } from "./helpers/money-db";

/** Phase 9a owner deductions: oldest first, spread over items, never negative. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
  await payoutsOn(t);
});
afterEach(async () => {
  await t.db.close();
});

const deductionRow = (id: string) =>
  t.one<{ remaining_cents: number; status: string }>("select to_jsonb(d) as r from public.owner_deductions d where id = $1", [id]);

it("applies the oldest open deduction first", async () => {
  const older = await deduction(t, 300, 60);
  const newer = await deduction(t, 300, 1);
  await completedBooking(t);
  await t.db.query("update public.owner_transfers set gross_cents = gross_cents"); // no-op
  const [due] = await claim(t);
  expect(due!.amountCents).toBe(400);
  expect(await deductionRow(older)).toMatchObject({ remaining_cents: 0, status: "settled" });
  expect(await deductionRow(newer)).toMatchObject({ remaining_cents: 0, status: "settled" });
});

it("a deduction larger than one item is spread over later items; an item reduced to 0 settles without Stripe", async () => {
  const big = await deduction(t, 1500, 10);
  const a = await completedBooking(t);
  expect(await claim(t)).toEqual([]); // reduced to 0: no Stripe call
  expect(await item(t, a.id)).toMatchObject({ status: "transferred", amount_cents: 0, deducted_cents: 1000 });
  expect(await deductionRow(big)).toMatchObject({ remaining_cents: 500, status: "open" });

  const b = await completedBooking(t);
  const [due] = await claim(t);
  expect(due!.amountCents).toBe(500);
  expect(await deductionRow(big)).toMatchObject({ remaining_cents: 0, status: "settled" });
  expect(await item(t, b.id)).toMatchObject({ deducted_cents: 500 });
});

it("a failed transfer releases its applications", async () => {
  const d = await deduction(t, 200);
  const { id } = await completedBooking(t);
  const [due] = await claim(t);
  await t.as("service_role");
  await t.db.query("select public.record_transfer_result($1, null, false, 'boom', true)", [due!.id]);
  await t.as("superuser");
  expect(await deductionRow(d)).toMatchObject({ remaining_cents: 200, status: "open" });
  expect(await item(t, id)).toMatchObject({ deducted_cents: 0, amount_cents: 1000 });
  expect(await t.one<number>("select count(*)::int as r from public.owner_deduction_applications")).toBe(0);
});

it("never takes an item or a deduction below zero", async () => {
  await t.fails(
    "insert into public.owner_deductions (owner_id, kind, amount_cents, remaining_cents) values ('00000000-0000-4000-8000-00000000000a', 'cancellation_fee', 10, -1)",
    /check/,
  );
  await deduction(t, 5000);
  const { id } = await completedBooking(t);
  await claim(t);
  expect(await item(t, id)).toMatchObject({ amount_cents: 0 });
});
