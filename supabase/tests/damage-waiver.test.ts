// @vitest-environment node
import { LISTING, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { asParty, captureHold, claimRow, complete, fileClaim, items, returnedBooking } from "./helpers/charges-db";
import { moneyCheck, payoutsOn } from "./helpers/money-db";

/** Phase 9c damage waiver: deductible 5000, coverage 15000 (the booking's protection_terms). */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.query("update public.listings set item_value_cents = 30000 where id = $1", [LISTING]);
});
afterEach(async () => {
  await t.db.close();
});

const accept = (id: string) => asParty(t, RENTER, "select public.respond_damage_claim($1, 'accept') as r", [id]);

it("amount at or below the deductible: the renter pays it all, no waiver", async () => {
  const id = await returnedBooking(t);
  await fileClaim(t, id, 5000);
  await accept(id);
  expect(await claimRow(t, id)).toMatchObject({ renter_cents: 5000, waiver_cents: 0 });
  expect(await items(t, id)).toEqual([]);
});

it("between: renter pays the deductible, the platform pays the rest from its balance; money adds up", async () => {
  await payoutsOn(t);
  const id = await returnedBooking(t);
  await fileClaim(t, id, 8000);
  await accept(id);
  expect(await claimRow(t, id)).toMatchObject({ renter_cents: 5000, waiver_cents: 3000 });
  await captureHold(t, id, 40);
  expect(await items(t, id)).toEqual([
    expect.objectContaining({ kind: "damage", source_part: "hold", gross_cents: 5000, stripe_fee_cents: 40 }),
    expect.objectContaining({ kind: "waiver", source_part: "main", source_charge_id: null, gross_cents: 3000, status: "scheduled" }),
  ]);
  expect((await moneyCheck(t, id)).ok).toBe(true);
});

it("above the protected cap refused", async () => {
  const id = await returnedBooking(t);
  await expect(fileClaim(t, id, 20001, { lossKind: "repair" })).rejects.toThrow(/claim_above_max/);
});

it("uses the booking's protection_terms, not today's config", async () => {
  const id = await returnedBooking(t);
  await t.db.query("update public.platform_config set damage_waiver_deductible_cents = 1000, protection_coverage_cents = 100");
  await fileClaim(t, id, 8000);
  await accept(id);
  expect(await claimRow(t, id)).toMatchObject({ renter_cents: 5000, waiver_cents: 3000 });
});

it("an unprotected booking has no waiver", async () => {
  const id = await returnedBooking(t, { amounts: { protectionCents: 0, totalCents: 1177 } });
  await fileClaim(t, id, 8000);
  await accept(id);
  expect(await claimRow(t, id)).toMatchObject({ protected: false, renter_cents: 8000, waiver_cents: 0 });
});

describe("shortfall alert", () => {
  const alerts = () => t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'protection_shortfall'");

  it("fires when waiver payouts exceed protection fees in the window", async () => {
    const id = await returnedBooking(t); // protection fee 100
    await fileClaim(t, id, 8000);
    await accept(id);
    expect(await alerts()).toBe(1);
  });

  it("not when protection fees cover the payouts", async () => {
    const id = await returnedBooking(t, { amounts: { protectionCents: 5000, totalCents: 6177 } });
    await fileClaim(t, id, 8000);
    await accept(id);
    await complete(t, id);
    expect(await alerts()).toBe(0);
  });
});
