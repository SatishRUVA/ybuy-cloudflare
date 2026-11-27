// @vitest-environment node
import { LISTING, OWNER, buildSnapshot, book, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 9b: owner cancellation fee (deduction) and the cancellation limit (cancel_review pause). */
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

let day = 3;
async function paid(fee: number | null = 67) {
  day += 3;
  const id = await book(t, { start: day, end: day + 1 });
  await confirm(t, id);
  if (fee !== null) await t.db.query("update public.booking_payments set stripe_fee_cents = $2 where booking_id = $1", [id, fee]);
  return id;
}

async function ownerCancel(id: string) {
  await t.as("authenticated", OWNER);
  const r = await t.one<{ ownerFeeCents: number; listingsPaused: boolean }>(
    "select public.booking_cancel_paid($1, 'Item broke', 'owner') as r",
    [id],
  );
  await t.as("superuser");
  return r;
}

const deductions = () =>
  t.db.query<{ kind: string; amount_cents: number }>("select kind, amount_cents from public.owner_deductions order by created_at");

beforeEach(() => {
  day = 3;
});

it("fee = the charge's Stripe fee, recorded as a cancellation_fee deduction", async () => {
  const id = await paid(67);
  await t.as("authenticated", OWNER);
  const q = await t.one<{ ownerFeeCents: number; cancellationsLeft: number }>("select public.booking_cancel_quote($1) as r", [id]);
  expect(q).toMatchObject({ ownerFeeCents: 67, cancellationsLeft: 2 });
  expect((await ownerCancel(id)).ownerFeeCents).toBe(67);
  expect((await deductions()).rows).toEqual([{ kind: "cancellation_fee", amount_cents: 67 }]);
});

it("stripe_fee mode with the fee unknown: the deduction is added when the fee arrives", async () => {
  const id = await paid(null);
  await ownerCancel(id);
  expect((await deductions()).rows).toEqual([]);
  await t.db.query("update public.booking_payments set stripe_fee_cents = 70 where booking_id = $1", [id]);
  expect((await deductions()).rows).toEqual([{ kind: "cancellation_fee", amount_cents: 70 }]);
});

it("fixed and none modes", async () => {
  await t.db.query("update public.platform_config set owner_cancel_fee_mode = 'fixed', owner_cancel_fee_fixed_cents = 500");
  expect((await ownerCancel(await paid())).ownerFeeCents).toBe(500);
  await t.db.query("update public.platform_config set owner_cancel_fee_mode = 'none'");
  expect((await ownerCancel(await paid())).ownerFeeCents).toBe(0);
  expect((await deductions()).rows).toEqual([{ kind: "cancellation_fee", amount_cents: 500 }]);
});

it("the Nth cancellation in the window pauses listings with cancel_review; the owner can't unpause", async () => {
  expect((await ownerCancel(await paid())).listingsPaused).toBe(false);
  expect((await ownerCancel(await paid())).listingsPaused).toBe(false);
  const third = await paid();
  expect((await ownerCancel(third)).listingsPaused).toBe(true);
  expect(await t.one("select paused_reason as r from public.listings where id = $1", [LISTING])).toBe("cancel_review");
  expect(await t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'owner_cancel_review'")).toBe(1);
  expect(
    await t.one<number>("select count(*)::int as r from public.listing_review_events where action = 'paused_cancel_review'"),
  ).toBe(1);

  await t.as("authenticated", OWNER);
  await t.fails("select public.listing_set_paused($1, false)", /cancel_review/, [LISTING]);
  await t.fails("update public.listings set status = 'published' where id = $1", /cancel_review|permission denied/, [LISTING]);
  await t.fails("select public.release_cancel_review($1)", /permission denied|forbidden/, [OWNER]);

  await t.as("service_role");
  await t.fails("select public.release_cancel_review($1)", /permission denied/, [OWNER]);
  await t.as("superuser"); // SQL editor
  expect(await t.one<number>("select public.release_cancel_review($1) as r", [OWNER])).toBe(1);
  // No payout account in this fixture: the listing stays paused, now for payouts.
  expect(await t.one("select paused_reason as r from public.listings where id = $1", [LISTING])).toBe("payouts_disabled");
});

it("cancellations outside the window don't count", async () => {
  await ownerCancel(await paid());
  await ownerCancel(await paid());
  await t.db.query("update public.booking_cancellations set created_at = now() - interval '91 days'");
  expect((await ownerCancel(await paid())).listingsPaused).toBe(false);
});
