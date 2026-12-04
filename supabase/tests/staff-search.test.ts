// @vitest-environment node
import { LISTING, OWNER, OTHER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";

/** Phase 13d: global staff search is role-gated and returns masked contact details. */
const ADMIN = "00000000-0000-4000-8000-000000000030";
const nowSec = () => Math.floor(Date.now() / 1000);

let snapshot: File | Blob;
let t: Db;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`insert into auth.users (id, email, phone, email_confirmed_at) values
    ('${ADMIN}', 'admin@ybuy.test', null, now())`);
  await t.db.query(`update auth.users set phone = '+1 214 555 0199' where id = '${OWNER}'`);
  await t.db.query(`update public.profiles set first_name = 'Maya', last_name = 'Lindqvist' where id = '${OWNER}'`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values ('${ADMIN}', 'admin', 'active')`);
  await t.db.query(`insert into public.bookings (
      id, renter_id, listing_id, owner_id, start_date, end_date, quantity, handoff, status,
      rental_cents, service_fee_cents, tax_cents, total_cents, hold_cents, quote)
    values ('11111111-1111-4111-8111-111111111111', '${RENTER}', '${LISTING}', '${OWNER}',
      current_date + 3, current_date + 5, 1, 'pickup', 'draft', 1000, 100, 0, 1100, 0, '{}'::jsonb)`);
  await t.db.query(`insert into public.booking_payments (
      booking_id, amount_cents, owner_share_cents, platform_share_cents, status,
      payment_intent_id, charge_id, paid_at)
    values ('11111111-1111-4111-8111-111111111111', 1000, 900, 100, 'paid',
      'pi_search_123456', 'ch_search_123456', now())`);
  await t.db.query(`insert into public.support_requests (user_id, kind, topic, message)
    values ('${OWNER}', 'problem', 'Payout question', 'Where is my transfer?')`);
});

afterEach(async () => {
  await t.db.close();
});

async function asStaff(id: string, aal = "aal2") {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: id,
      aal,
      amr: [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() }],
    }),
  ]);
}

const search = async (q: string) =>
  t.one<Record<string, unknown>>("select public.staff_search($1) as r", [q]);

type Result = {
  kind: string;
  id: string;
  title: string;
  subtitle: string | null;
  reference: string | null;
  emailMasked: string | null;
  phoneMasked: string | null;
};

it("finds people by name, email and phone digits but returns only masked contact details", async () => {
  await asStaff(ADMIN);
  const byName = await search("Maya");
  expect(byName.ok).toBe(true);
  const people = (byName.results as Result[]).filter((r) => r.kind === "customer");
  expect(people).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: OWNER,
        emailMasked: "o***@example.com",
        phoneMasked: expect.stringMatching(/0199$/),
      }),
    ]),
  );

  const byPhone = await search("0199");
  expect((byPhone.results as Result[]).some((r) => r.id === OWNER && r.kind === "customer")).toBe(true);
  const byEmail = await search("owner@example.com");
  expect((byEmail.results as Result[]).some((r) => r.id === OWNER && r.kind === "customer")).toBe(true);
});

it("finds bookings, Stripe ids and tickets without exposing the raw Stripe id", async () => {
  await asStaff(ADMIN);
  const booking = await search("11111111");
  expect((booking.results as Result[]).some((r) => r.kind === "booking")).toBe(true);

  const payment = await search("pi_search_123456");
  const matches = (payment.results as Result[]).filter((r) => r.kind === "payment");
  expect(matches).toHaveLength(1);
  expect(matches[0]?.subtitle).toContain("…");
  expect(JSON.stringify(matches)).not.toContain("pi_search_123456");

  const ticket = await search("Payout question");
  expect((ticket.results as Result[]).some((r) => r.kind === "ticket")).toBe(true);
});

it("matches public_code as soon as the 13c column exists", async () => {
  await t.as("superuser");
  const hasColumn = await t.one<boolean>(
    `select exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'bookings' and column_name = 'public_code') as r`,
  );
  if (!hasColumn) {
    await t.db.query("alter table public.bookings add column public_code text");
  }
  await t.db.query("update public.bookings set public_code = 'BK-7K4Q2M' where id = $1", [
    "11111111-1111-4111-8111-111111111111",
  ]);
  await asStaff(ADMIN);
  const found = await search("bk-7k4q2m");
  expect(
    (found.results as Result[]).some(
      (r) => r.kind === "booking" && r.reference === "BK-7K4Q2M",
    ),
  ).toBe(true);
});

it("refuses non-staff and AAL1 callers, and ignores very short queries", async () => {
  await asStaff(OTHER);
  const refused = await search("Maya");
  expect(refused).toMatchObject({ ok: false, code: "forbidden" });

  await asStaff(ADMIN, "aal1");
  expect(await search("Maya")).toMatchObject({ ok: false, code: "mfa_required" });

  await asStaff(ADMIN);
  expect(await search("M")).toMatchObject({ ok: true, results: [] });

  await t.as("superuser");
  const audits = await t.one<number>(
    "select count(*)::int as r from public.admin_audit_log where action = 'staff_search' and result = 'refused'",
  );
  expect(audits).toBe(2);
});
