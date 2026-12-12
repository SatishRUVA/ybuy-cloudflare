// @vitest-environment node
import { AMOUNTS, book, buildSnapshot, confirm, isoDate, LISTING, openDb, OTHER, OWNER, RENTER, slot, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); });
beforeEach(async () => { t = await openDb(snapshot); });
afterEach(async () => { await t.db.close(); });

async function asReservationOwner() {
  await t.as("superuser");
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "authenticated", sub: RENTER })]);
}

async function priceReservationAsFree(id: string) {
  await t.as("superuser");
  await t.db.query(`update public.booking_extensions
    set rental_cents = 0, service_fee_cents = 0, total_cents = 0, charge_class = 'zero',
        idempotency_key = 'test:' || id, approval_required = false where id = $1`, [id]);
}

it("keeps extension holds in every patched stock, capacity, and booking guard function", async () => {
  const expected: Array<[string, string]> = [
    ["public.listing_units_available(uuid,date,date)", "booking_reserved_last_day"],
    ["public.listing_unavailable_days(uuid,integer,date,date)", "booking_reserved_last_day"],
    ["public.get_delivery_slots(uuid,date,date)", "delivery_slot_used"],
    ["public.create_booking_unchecked(uuid,uuid,date,date,integer,text,jsonb,jsonb,boolean,boolean,public.delivery_type,text,text,text,uuid,uuid,timestamptz,timestamptz)", "delivery_slot_used"],
    ["public.respond_reschedule(uuid,boolean)", "delivery_slot_used"],
    ["public.bookings_before_write()", "booking_extensions"],
  ];
  for (const [signature, reference] of expected) {
    expect(await t.one<string>("select pg_get_functiondef($1::regprocedure) as r", [signature])).toContain(reference);
  }
});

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

it("holds extension stock once, refuses overlapping bookings, and releases expired holds", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.db.query("update public.listing_pricing set quantity = 1 where listing_id = $1", [LISTING]);
  await t.db.query("update public.platform_config set extension_hold_minutes = 2");
  await asReservationOwner();
  const request = () => t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(7), slot(7, 9)],
  );
  const first = await request();
  expect((await request()).id).toBe(first.id);
  await t.as("superuser");
  expect(await t.one<boolean>(
    "select expires_at between now() + interval '1 minute' and now() + interval '2 minutes' as r from public.booking_extensions where id = $1",
    [first.id],
  )).toBe(true);
  expect(await t.one<number>(
    "select public.listing_units_available($1, $2::date, $3::date) as r", [LISTING, isoDate(5), isoDate(6)],
  )).toBe(0);
  expect(await t.one<string[]>(
    "select public.listing_unavailable_days($1, 1, $2::date, $2::date)::text[] as r", [LISTING, isoDate(5)],
  )).toContain(isoDate(5));
  await expect(book(t, { start: 5, end: 6, renter: OTHER })).rejects.toThrow(/insufficient_quantity/);
  await t.as("superuser");
  await t.db.query("update public.booking_extensions set expires_at = now() - interval '1 minute' where id = $1", [first.id]);
  expect(await t.one<number>(
    "select public.listing_units_available($1, $2::date, $3::date) as r", [LISTING, isoDate(5), isoDate(6)],
  )).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(7, 9)])).toBe(0);
  await asReservationOwner();
  expect((await request()).id).not.toBe(first.id);
});

it("refuses a taken pickup window and preserves both windows until confirmation", async () => {
  const id = await book(t);
  await confirm(t, id);
  const other = await book(t, { start: 6, end: 8, renter: OTHER });
  await confirm(t, other);
  await asReservationOwner();
  await t.fails("select public.request_booking_extension($1, $2::date, $3::timestamptz)",
    /pickup_slot_full/, [id, isoDate(6), slot(6, 9)]);
  const extension = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(6), slot(6, 11)],
  );
  await priceReservationAsFree(extension.id);
  await t.as("superuser");
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 11)])).toBe(1);
  expect(await t.one<number>(
    "select public.listing_units_available($1, $2::date, $3::date) as r", [LISTING, isoDate(3), isoDate(4)],
  )).toBe(1);
  await t.as("authenticated", RENTER);
  await t.fails("select public.confirm_booking_extension($1)", /permission denied/, [extension.id]);
  await t.as("service_role");
  const confirmed = await t.one("select public.confirm_booking_extension($1) as r", [extension.id]);
  expect(await t.one("select public.confirm_booking_extension($1) as r", [extension.id])).toEqual(confirmed);
  await t.as("superuser");
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(0);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 11)])).toBe(1);
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(6));
  expect(await t.one<boolean>(
    "select window_start = $2::timestamptz as r from public.booking_legs where booking_id = $1 and leg = 'return'",
    [id, slot(6, 11)],
  )).toBe(true);
  await t.fails("update public.bookings set end_date = $2::date where id = $1", /booking terms and amounts cannot change/,
    [id, isoDate(8)]);
});

it("releases a pending window without changing the original and prevents other users releasing it", async () => {
  const id = await book(t);
  await confirm(t, id);
  await asReservationOwner();
  const extension = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(6), slot(6, 9)],
  );
  await t.as("authenticated", OTHER);
  await t.fails("select public.release_booking_extension($1)", /extension_not_found/, [extension.id]);
  expect(await t.one<number>("select count(*)::integer as r from public.booking_extensions")).toBe(0);
  await t.as("authenticated", RENTER);
  await t.db.query("select public.release_booking_extension($1)", [extension.id]);
  await t.as("superuser");
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 9)])).toBe(0);
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(5));
  await t.as("service_role");
  await t.fails("select public.confirm_booking_extension($1)", /extension_closed/, [extension.id]);
  await asReservationOwner();
  const second = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, $3::timestamptz) as r",
    [id, isoDate(6), slot(6, 9)],
  );
  await t.as("service_role");
  expect(await t.one<{ status: string }>("select public.release_booking_extension($1) as r", [second.id]))
    .toMatchObject({ status: "released" });
});

it("counts pending return delivery windows in capacity and releases the old slot on confirmation", async () => {
  const id = await book(t);
  await confirm(t, id);
  const other = await book(t, { start: 6, end: 8, renter: OTHER });
  await confirm(t, other);
  const slots = await t.one<{ old: string; next: string }>(
    `with inserted as (
       insert into public.delivery_slots (listing_id, slot_date, window_start, window_end)
       values ($1, $2::date, '09:00', '10:00'), ($1, $3::date, '09:00', '10:00')
       returning id, slot_date
     ) select jsonb_build_object('old', min(id::text) filter (where slot_date = $2::date),
                                  'next', min(id::text) filter (where slot_date = $3::date)) as r from inserted`,
    [LISTING, isoDate(5), isoDate(6)],
  );
  await t.db.query("update public.booking_legs set mode = 'delivery' where booking_id = $1 and leg = 'return'", [id]);
  await t.db.query("delete from public.pickup_slot_reservations where booking_id = $1 and leg = 'return'", [id]);
  await t.db.query("insert into public.delivery_slot_reservations (booking_id, slot_id, leg) values ($1, $2, 'return_pickup'), ($3, $4, 'return_pickup')",
    [id, slots.old, other, slots.next]);
  await asReservationOwner();
  await t.fails("select public.request_booking_extension($1, $2::date, null, $3)",
    /slot_full/, [id, isoDate(6), slots.next]);
  await t.as("superuser");
  await t.db.query("delete from public.delivery_slot_reservations where booking_id = $1", [other]);
  await asReservationOwner();
  const extension = await t.one<{ id: string }>(
    "select public.request_booking_extension($1, $2::date, null, $3) as r", [id, isoDate(6), slots.next],
  );
  await priceReservationAsFree(extension.id);
  await t.as("superuser");
  expect(await t.one<number>("select public.delivery_slot_used($1) as r", [slots.next])).toBe(1);
  const options = await t.one<Array<{ id: string; full: boolean }>>(
    "select public.get_delivery_slots($1, $2::date, $3::date) as r", [LISTING, isoDate(5), isoDate(6)],
  );
  expect(options.find((s) => s.id === slots.next)?.full).toBe(true);
  await t.as("service_role");
  await t.db.query("select public.confirm_booking_extension($1)", [extension.id]);
  await t.as("superuser");
  expect(await t.one<number>("select public.delivery_slot_used($1) as r", [slots.old])).toBe(0);
  expect(await t.one<number>("select public.delivery_slot_used($1) as r", [slots.next])).toBe(1);
});

it("confirms waived instant extensions from snapshot prices and records the owner's share", async () => {
  await t.db.query("update public.platform_config set service_fee_min_cents = 0");
  await t.db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [LISTING]);
  const id = await book(t, { amounts: { rentalCents: 2, totalCents: 279 } });
  await confirm(t, id);
  await t.db.query("update public.listing_pricing set daily_rate_cents = 900 where listing_id = $1", [LISTING]);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ rentalCents: number; totalCents: number; chargeClass: string; approvalRequired: boolean }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  );
  expect(quote).toMatchObject({ rentalCents: 1, totalCents: 1, chargeClass: "waived", approvalRequired: false });
  const request = await t.one<{ id: string; status: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4) as r",
    [id, isoDate(6), slot(6, 9), quote.totalCents],
  );
  expect(request.status).toBe("confirmed");
  await t.as("superuser");
  expect(await t.one<number>(
    "select count(*)::integer as r from public.money_ledger where booking_id = $1 and kind like 'extension_%'", [id],
  )).toBe(3);
  expect(await t.one<number>(
    "select public.booking_owner_net_cents(b) as r from public.bookings b where b.id = $1", [id],
  )).toBe(3);
  expect(await t.one<{ ok: boolean }>("select public.booking_money_check($1) as r", [id])).toMatchObject({ ok: true });
  await t.as("authenticated", RENTER);
  const next = await t.one<{ rentalCents: number }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(7)],
  );
  expect(next.rentalCents).toBe(1);
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set status = 'owner_review', review_ends_at = now() - interval '1 hour' where id = $1", [id]);
  await t.db.exec("set session_replication_role = origin");
  await t.db.query("update public.bookings set status = 'completed' where id = $1", [id]);
  expect(await t.one<{ gross_cents: number; source_charge_id: string | null }>(
    "select to_jsonb(o) as r from public.owner_transfers o where booking_id = $1 and kind = 'rental_share'", [id],
  )).toMatchObject({ gross_cents: 3, source_charge_id: null });
  expect(await t.one<{ ok: boolean }>("select public.booking_money_check($1) as r", [id])).toMatchObject({ ok: true });
});

it("confirms an instant zero-cost extension after re-tiering the original snapshot", async () => {
  await t.db.query(
    "update public.listing_pricing set weekly_discount_bps = 5000, monthly_discount_bps = 5000 where listing_id = $1",
    [LISTING],
  );
  const id = await book(t, { end: 9, amounts: { rentalCents: 3000, totalCents: 3277 } });
  await confirm(t, id);
  await t.db.query("update public.listing_pricing set weekly_discount_bps = 0, monthly_discount_bps = 0 where listing_id = $1", [LISTING]);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ chargeClass: string; totalCents: number }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(10)],
  );
  expect(quote).toMatchObject({ chargeClass: "zero", totalCents: 0 });
  expect(await t.one<{ status: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, 0) as r",
    [id, isoDate(10), slot(10, 10)],
  )).toMatchObject({ status: "confirmed" });
});

it("does not reserve or confirm a paid extension before payment is available", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ totalCents: number; chargeClass: string }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  );
  expect(quote.chargeClass).toBe("charge");
  await t.fails("select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4)",
    /extension_payment_unavailable/, [id, isoDate(6), slot(6, 9), quote.totalCents]);
  await t.fails("select public.request_booking_extension($1, $2::date, $3::timestamptz)",
    /permission denied/, [id, isoDate(6), slot(6, 9)]);
  expect(await t.one<number>("select count(*)::integer as r from public.booking_extensions")).toBe(0);
});

it("uses the configured minimum service fee for a positive extension", async () => {
  await t.db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [LISTING]);
  const id = await book(t, { amounts: { rentalCents: 2, totalCents: 279 } });
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  expect(await t.one<{ rentalCents: number; serviceFeeCents: number; chargeClass: string }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  )).toMatchObject({ rentalCents: 1, serviceFeeCents: 150, chargeClass: "charge" });
});

it("holds request-mode extensions for the configured approval period and lets only the owner decide", async () => {
  await t.db.query("update public.listings set booking_mode = 'request' where id = $1", [LISTING]);
  await t.db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [LISTING]);
  await t.db.query("update public.platform_config set extension_hold_minutes = 2, booking_request_hours = 4, service_fee_min_cents = 0");
  const id = await book(t, { amounts: { rentalCents: 2, totalCents: 279 } });
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  const quote = await t.one<{ totalCents: number; approvalRequired: boolean }>(
    "select public.quote_booking_extension($1, $2::date) as r", [id, isoDate(6)],
  );
  expect(quote.approvalRequired).toBe(true);
  const extension = await t.one<{ id: string; status: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4) as r",
    [id, isoDate(6), slot(6, 9), quote.totalCents],
  );
  expect(extension.status).toBe("pending");
  await t.fails("select public.respond_booking_extension($1, $2, true)", /extension_not_found/, [id, extension.id]);
  await t.as("service_role");
  await t.fails("select public.confirm_booking_extension($1)", /extension_approval_required/, [extension.id]);
  await t.as("superuser");
  expect(await t.one<boolean>(
    "select expires_at between now() + interval '3 hours 59 minutes' and now() + interval '4 hours' as r from public.booking_extensions where id = $1",
    [extension.id],
  )).toBe(true);
  expect(await t.one<number>(
    "select count(*)::integer as r from public.notifications where user_id = $1 and payload->>'event' = 'extension_requested'",
    [OWNER],
  )).toBe(1);
  await t.as("authenticated", OWNER);
  expect(await t.one<{ status: string }>("select public.respond_booking_extension($1, $2, false) as r", [id, extension.id]))
    .toMatchObject({ status: "released" });
  await t.as("superuser");
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(5));
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(5, 10)])).toBe(1);
  expect(await t.one<number>("select public.pickup_slot_used($1, $2) as r", [LISTING, slot(6, 9)])).toBe(0);
  await t.as("authenticated", RENTER);
  const next = await t.one<{ id: string }>(
    "select public.submit_booking_extension($1, $2::date, $3::timestamptz, null, $4) as r",
    [id, isoDate(6), slot(6, 9), quote.totalCents],
  );
  await t.as("authenticated", OWNER);
  expect(await t.one<{ status: string }>("select public.respond_booking_extension($1, $2, true) as r", [id, next.id]))
    .toMatchObject({ status: "confirmed" });
  await t.as("superuser");
  expect(await t.one<string>("select end_date::text as r from public.bookings where id = $1", [id])).toBe(isoDate(6));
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
