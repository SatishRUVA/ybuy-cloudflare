// @vitest-environment node
import { OTHER, OWNER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); });
beforeEach(async () => { t = await openDb(snapshot); });
afterEach(async () => { await t.db.close(); });

type Overview = {
  rentingNow: number;
  lendingNow: number;
  paidOutThisMonthCents: number;
  actions: Array<{ kind: string; bookingId?: string; auctionId?: string; listingId?: string; dueAt: string }>;
  comingUp: Array<{ bookingId: string; role: string; amountCents: number }>;
};
async function overview(user: string) {
  await t.as("authenticated", user);
  const result = await t.one<Overview>("select public.activity_overview() as r");
  await t.as("superuser");
  return result;
}

it("scopes bookings and counts to the caller, orders bookings and uses owner net", async () => {
  const ids = [];
  for (let i = 0; i < 4; i++) {
    const id = await book(t, { start: 3 + i * 2, end: 4 + i * 2 });
    await confirm(t, id);
    ids.push(id);
  }
  await t.db.exec("set session_replication_role = replica");
  for (const [i, status] of ["in_progress", "return_due", "overdue", "owner_review"].entries()) {
    await t.db.query("update public.bookings set status = $2::public.booking_status where id = $1", [ids[i], status]);
  }
  await t.db.exec("set session_replication_role = origin");
  const renter = await overview(RENTER);
  expect(renter.rentingNow).toBe(3);
  expect(renter.lendingNow).toBe(0);
  expect(renter.comingUp.map((x) => x.bookingId)).toEqual(ids);
  expect(renter.comingUp[0]).toMatchObject({ role: "renter", amountCents: 1277 });
  const owner = await overview(OWNER);
  expect(owner.lendingNow).toBe(3);
  expect(owner.comingUp[0]).toMatchObject({ role: "owner", amountCents: 1000 });
  expect(owner.actions).toEqual([expect.objectContaining({ kind: "return", bookingId: ids[3] })]);
  expect(await overview(OTHER)).toMatchObject({ rentingNow: 0, lendingNow: 0, paidOutThisMonthCents: 0, actions: [], comingUp: [] });
  await t.as("anon");
  await t.fails("select public.activity_overview()", /permission denied/);
});

it("uses the profile-zone month boundary and the earnings page's net paid-out calculation", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query("update public.profiles set time_zone = 'America/Los_Angeles' where id = $1", [OWNER]);
  await t.db.query(`
    insert into public.owner_transfers (booking_id, owner_id, kind, gross_cents, amount_cents, reversed_cents, status, eligible_at, transferred_at)
    values
      ($1, $2, 'late_fee', 1000, 1000, 100, 'transferred', now(),
       date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles' - interval '1 minute'),
      ($1, $2, 'damage', 1000, 1000, 200, 'transferred', now(),
       date_trunc('month', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles')
  `, [id, OWNER]);
  expect((await overview(OWNER)).paidOutThisMonthCents).toBe(800);
  await t.as("authenticated", OWNER);
  const summary = await t.one<{ paidCents: number }>("select public.owner_earnings_summary() as r");
  expect(summary.paidCents).toBe(1700);
  await t.fails("select public.owner_paid_out_cents()", /permission denied/);
});

it("includes actionable pickup, extension, return, balance, auction and claim rows in due order", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set start_date = current_date, status = 'confirmed' where id = $1", [id]);
  await t.db.query(`
    insert into public.booking_extensions
      (booking_id, original_end_date, new_end_date, pickup_slot_start, window_start, window_end,
       expires_at, rental_cents, service_fee_cents, total_cents, charge_class, idempotency_key, approval_required)
    values ($1, current_date + 5, current_date + 6, now() + interval '1 day',
      now() + interval '1 day', now() + interval '2 days', now() + interval '4 hours',
      100, 0, 100, 'charge', 'activity-test-extension', true)
  `, [id]);
  await t.db.query(`
    insert into public.damage_claims
      (booking_id, owner_id, renter_id, amount_cents, max_cents, item_value_cents, protected, description, respond_by)
    values ($1, $2, $3, 100, 100, 100, false, 'Damage', now() + interval '6 hours')
  `, [id, OWNER, RENTER]);
  const charge = await t.one<string>(
    "insert into public.booking_charges (booking_id, kind, amount_cents) values ($1, 'damage', 100) returning id as r", [id],
  );
  await t.db.query(`
    insert into public.renter_balances (renter_id, booking_id, booking_charge_id, owner_id, kind, amount_cents, remaining_cents)
    values ($1, $2, $3, $4, 'damage', 100, 100)
  `, [RENTER, id, charge, OWNER]);
  const auction = await t.one<string>(`
    insert into public.auctions (listing_id, owner_id, start_date, end_date, quantity, starting_price_cents,
      starts_at, ends_at, original_ends_at, pickup_cutoff, status)
    select listing_id, owner_id, current_date + 10, current_date + 11, 1, 100,
      now() - interval '2 hours', now() - interval '1 hour', now() - interval '1 hour',
      now() + interval '1 day', 'offered' from public.bookings where id = $1 returning id as r
  `, [id]);
  const bid = await t.one<string>(
    "insert into public.bids (auction_id, bidder_id, amount_cents) values ($1, $2, 100) returning id as r",
    [auction, RENTER],
  );
  await t.db.query(`
    insert into public.auction_offers (auction_id, bid_id, bidder_id, rank, daily_rate_cents, expires_at)
    values ($1, $2, $3, 1, 100, now() + interval '5 hours')
  `, [auction, bid, RENTER]);
  await t.db.exec("set session_replication_role = origin");
  const renter = await overview(RENTER);
  expect(renter.actions.map((x) => x.kind)).toEqual(expect.arrayContaining(["pickup", "balance", "auction", "claim"]));
  expect(renter.actions.find((x) => x.kind === "auction")).toMatchObject({ auctionId: auction, listingId: "40000000-0000-4000-8000-000000000001" });
  expect(renter.actions.map((x) => Date.parse(x.dueAt))).toEqual([...renter.actions.map((x) => Date.parse(x.dueAt))].sort((a, b) => a - b));
  expect((await overview(OWNER)).actions.map((x) => x.kind)).toEqual(expect.arrayContaining(["pickup", "extension"]));
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set status = 'owner_review' where id = $1", [id]);
  await t.db.exec("set session_replication_role = origin");
  expect((await overview(OWNER)).actions.map((x) => x.kind)).toContain("return");
  expect((await overview(OTHER)).actions).toEqual([]);
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set quote = jsonb_build_object('auction', jsonb_build_object('id', $2::uuid)) where id = $1", [id, auction]);
  await t.db.exec("set session_replication_role = origin");
  expect((await overview(OWNER)).comingUp).toEqual([]);
  expect((await overview(RENTER)).comingUp).toHaveLength(1);
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set status = 'confirmed', handoff = 'delivery' where id = $1", [id]);
  await t.db.exec("set session_replication_role = origin");
  expect((await overview(RENTER)).actions.map((x) => x.kind)).not.toContain("pickup");
});

it("caps actions at ten and coming-up bookings at five in ascending order", async () => {
  const ids = [];
  for (let i = 0; i < 11; i++) {
    const id = await book(t, { start: 3 + i * 2, end: 4 + i * 2 });
    await confirm(t, id);
    ids.push(id);
    await t.db.query(`
      insert into public.damage_claims
        (booking_id, owner_id, renter_id, amount_cents, max_cents, item_value_cents, protected, description, respond_by)
      values ($1, $2, $3, 100, 100, 100, false, 'Damage', now() + make_interval(hours => $4))
    `, [id, OWNER, RENTER, 11 - i]);
  }
  const result = await overview(RENTER);
  expect(result.actions).toHaveLength(10);
  expect(result.actions.map((a) => a.bookingId)).toEqual(ids.slice(1).reverse());
  expect(result.comingUp.map((b) => b.bookingId)).toEqual(ids.slice(0, 5));
});
