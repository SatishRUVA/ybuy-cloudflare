// @vitest-environment node
import { AMOUNTS, book, buildSnapshot, confirm, isoDate, LISTING, openDb, OTHER, OWNER, RENTER, slot, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); });
beforeEach(async () => { t = await openDb(snapshot); });
afterEach(async () => { await t.db.close(); });

it("only exposes price-checked booking creation to the service role", async () => {
  const signature = "(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz)";
  for (const role of ["anon", "authenticated", "service_role"]) {
    for (const name of ["create_booking", "create_booking_checked", "create_booking_unchecked"]) {
      expect(await t.one<boolean>(
        "select has_function_privilege($1, $2, 'execute') as r", [role, `public.${name}${signature}`],
      )).toBe(false);
    }
    expect(await t.one<boolean>(
      "select has_function_privilege($1, $2, 'execute') as r",
      [role, `public.create_booking${signature.slice(0, -1)},jsonb)`],
    )).toBe(role === "service_role");
  }
  await t.as("service_role");
  await t.fails(
    `select public.create_booking($1::uuid, $2::uuid, $3::date, $4::date, 1, 'pickup', '{}'::jsonb, '{}'::jsonb)`,
    /permission denied/, [RENTER, LISTING, isoDate(3), isoDate(5)],
  );
});

it("snapshots the original listing terms and prevents later changes", async () => {
  await t.db.query("update public.listing_pricing set weekly_discount_bps = 1000, monthly_discount_bps = 2000 where listing_id = $1", [LISTING]);
  const id = await book(t);
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900, weekly_discount_bps = 0, monthly_discount_bps = 0 where listing_id = $1", [LISTING]);
  const terms = await t.one<Record<string, unknown>>("select pricing_terms as r from public.bookings where id = $1", [id]);
  expect(terms).toMatchObject({ kind: "standard", daily_rate_cents: 500, weekly_discount_bps: 1000, monthly_discount_bps: 2000 });
  await t.fails("update public.bookings set pricing_terms = '{}' where id = $1", /pricing terms cannot change/, [id]);
});

it("records pricing terms without validating booking amounts", async () => {
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  const id = await book(t);
  expect(await t.one<{ daily_rate_cents: number }>(
    "select pricing_terms as r from public.bookings where id = $1", [id],
  )).toMatchObject({ daily_rate_cents: 900 });
});

it("rejects stale quote terms before creating a booking", async () => {
  const create = `select public.create_booking(
    renter => $1, target => $2, start_date => $3::date, end_date => $4::date, quantity => 1,
    handoff => 'pickup', amounts => $5::jsonb, quote => '{}'::jsonb,
    protection => false, installation => false, delivery_type => null, delivery_street => null,
    delivery_unit => null, delivery_postal_code => null, drop_off_slot => null, return_slot => null,
    pickup_window => $6::timestamptz, return_window => $7::timestamptz, p_pricing_inputs => $8::jsonb) as r`;
  const params = [RENTER, LISTING, isoDate(3), isoDate(5), JSON.stringify(AMOUNTS),
    slot(3, 9), slot(5, 10), JSON.stringify({ dailyRateCents: 500, discountTiers: [] })];
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  await t.as("service_role");
  await t.fails(create, /price_changed/, params);
  await t.as("superuser");
  await t.db.query("update public.listing_pricing set daily_rate_cents = 500, weekly_discount_bps = 1000, monthly_discount_bps = 1000 where listing_id = $1", [LISTING]);
  await t.as("service_role");
  await t.fails(create, /price_changed/, params);
  params[7] = JSON.stringify({ dailyRateCents: 500, discountTiers: [{ minDays: 7, percentOffBps: 1000 }] });
  const booking = await t.one<{ id: string }>(create, params);
  await t.as("superuser");
  expect(await t.one<{ daily_rate_cents: number; weekly_discount_bps: number }>(
    "select pricing_terms as r from public.bookings where id = $1", [booking.id],
  )).toMatchObject({ daily_rate_cents: 500, weekly_discount_bps: 1000 });
});

it("re-tiers the whole rental using its snapshot without charging earlier extensions twice", async () => {
  await t.db.query("update public.listing_pricing set daily_rate_cents = 2000, weekly_discount_bps = 1000, monthly_discount_bps = 1000 where listing_id = $1", [LISTING]);
  const id = await book(t, { end: 8, amounts: { rentalCents: 10000, totalCents: 10277 } });
  await t.db.query("update public.listing_pricing set daily_rate_cents = 3000, weekly_discount_bps = 0 where listing_id = $1", [LISTING]);
  const quote = (end: number, paid: number) => t.one<number>(
    "select public.extension_rental_cents(b, b.end_date, $2::date, $3) as r from public.bookings b where b.id = $1",
    [id, isoDate(end), paid],
  );
  expect(await quote(10, 0)).toBe(2600);
  expect(await quote(11, 2600)).toBe(1800);
});

it("uses the original applied discount for legacy bookings and refuses legacy auctions", async () => {
  const id = await book(t);
  const legacy = `jsonb_populate_record(b, '{"pricing_terms":null,"discount_cents":100}'::jsonb)`;
  expect(await t.one<number>(
    `select public.extension_rental_cents(${legacy}, b.end_date, $2::date, 0) as r from public.bookings b where b.id = $1`,
    [id, isoDate(6)],
  )).toBe(450);
  await t.fails(
    `select public.extension_rental_cents(jsonb_populate_record(b, '{"pricing_terms":null,"quote":{"auction":{}}}'::jsonb), b.end_date, $2::date, 0) from public.bookings b where b.id = $1`,
    /extension_needs_support/, [id, isoDate(6)],
  );
});

it("uses the captured auction listing rate rather than the winning bid", async () => {
  const id = await book(t);
  const booking = `jsonb_populate_record(b, '{"pricing_terms":{"kind":"auction","daily_rate_cents":900}}'::jsonb)`;
  expect(await t.one<number>(
    `select public.extension_rental_cents(${booking}, b.end_date, $2::date, 0) as r from public.bookings b where b.id = $1`,
    [id, isoDate(6)],
  )).toBe(900);
});

it("classifies zero, waived, and chargeable extension totals without changing the owner share", async () => {
  const amounts = (rental: number, fee: number) => t.one<{
    chargeCents: number; waivedCents: number; ownerShareCents: number;
  }>("select public.extension_charge_amounts($1, $2) as r", [rental, fee]);
  expect(await amounts(0, 0)).toMatchObject({ chargeCents: 0, waivedCents: 0, ownerShareCents: 0 });
  expect(await amounts(40, 9)).toMatchObject({ chargeCents: 0, waivedCents: 49, ownerShareCents: 40 });
  expect(await amounts(40, 10)).toMatchObject({ chargeCents: 50, waivedCents: 0, ownerShareCents: 40 });
});

it("locks an extension only for its renter while the booking is open and dates fit", async () => {
  for (const role of ["anon", "authenticated", "service_role"]) {
    expect(await t.one<boolean>(
      "select has_function_privilege($1, 'public.lock_rental_extension(uuid,date)', 'execute') as r", [role],
    )).toBe(false);
  }
  const id = await book(t);
  const check = () => t.one<string>(
    "select (public.lock_rental_extension($1, $2::date)).id as r", [id, isoDate(6)],
  );
  const claims = async (id: string) => {
    await t.as("superuser");
    await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: id })]);
  };
  await claims(RENTER);
  await expect(check()).rejects.toThrow(/not_allowed/);
  await confirm(t, id);
  await claims(OWNER);
  await expect(check()).rejects.toThrow(/booking_not_found/);
  await claims(RENTER);
  expect(await check()).toBe(id);
  await t.fails(
    "select public.lock_rental_extension($1, $2::date)", /invalid_dates/, [id, isoDate(500)],
  );
  await t.db.query("update public.listings set opens_on = $2::date, closes_on = $3::date where id = $1",
    [LISTING, isoDate(1), isoDate(4)]);
  await expect(check()).rejects.toThrow(/outside_window/);
});

it("refuses extension dates blocked or reserved by another booking", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query("update public.listing_pricing set quantity = 1 where listing_id = $1", [LISTING]);
  const next = await book(t, { start: 5, end: 7, renter: OTHER });
  await confirm(t, next);
  await t.as("superuser");
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: RENTER })]);
  await t.fails("select public.lock_rental_extension($1, $2::date)", /dates_unavailable/, [id, isoDate(7)]);
  await t.db.query("update public.bookings set status = 'cancelled' where id = $1", [next]);
  await t.db.query(
    "insert into public.listing_availability (listing_id, starts_on, ends_on, kind) values ($1, $2::date, $2::date, 'blocked')",
    [LISTING, isoDate(5)],
  );
  await t.fails("select public.lock_rental_extension($1, $2::date)", /dates_unavailable/, [id, isoDate(7)]);
});

it("keeps the first auction close price for later offers", async () => {
  const auction = await t.one<string>(
    `insert into public.auctions (listing_id, owner_id, start_date, end_date, quantity, starting_price_cents,
      starts_at, ends_at, original_ends_at, pickup_cutoff)
     values ($1, $2, $3::date, $4::date, 1, 500, now() - interval '1 day',
      now(), now(), now() + interval '1 day') returning id as r`,
    [LISTING, OWNER, isoDate(3), isoDate(5)],
  );
  const create = () => t.one<{ daily_rate_cents: number }>(
    `insert into public.bookings (renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff,
      rental_cents, discount_cents, service_fee_cents, delivery_cents, installation_cents, protection_cents,
      tax_cents, total_cents, hold_cents, quote)
     values ($1, $2, $3, $4::date, $5::date, 1, 'pickup', 800, 0, 0, 0, 0, 0, 0, 800, 0,
       jsonb_build_object('auction', jsonb_build_object('id', $6::uuid))) returning pricing_terms as r`,
    [RENTER, LISTING, OWNER, isoDate(3), isoDate(5), auction],
  );
  expect((await create()).daily_rate_cents).toBe(500);
  await t.db.query("update public.auctions set closed_at = now() where id = $1", [auction]);
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  expect((await create()).daily_rate_cents).toBe(500);
});

it("sends a late update and notification only for booking parties", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  await t.fails("select public.send_running_late($1, 17, null)", /invalid_request/, [id]);
  const message = await t.one<{ body: string }>("select public.send_running_late($1, -1, 'Near the park') as r", [id]);
  expect(message.body).toBe("Running 60+ minutes late. Near the park");
  await t.as("authenticated", OWNER);
  expect(await t.one<number>("select count(*)::integer as r from public.notifications where booking_id = $1 and payload->>'event' = 'running_late'", [id])).toBe(1);
  await t.db.query("select public.block_user($1)", [RENTER]);
  await t.as("authenticated", RENTER);
  await t.fails("select public.send_running_late($1, 15, null)", /blocked_pair/, [id]);
  await t.as("authenticated", OTHER);
  await t.fails("select public.send_running_late($1, 15, null)", /booking_not_found/, [id]);
});
