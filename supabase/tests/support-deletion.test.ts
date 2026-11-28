// @vitest-environment node
import { OTHER, OWNER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 10b: support requests and account deletion rules. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.exec(`
    update public.profiles set first_name = 'Rita', last_name = 'Renter', city = 'Omaha', postal_code = '68102',
      onboarding_completed_at = now() where id = '${RENTER}';
  `);
});
afterEach(async () => {
  await t.db.close();
});

describe("support requests", () => {
  const send = (who: string, kind = "contact", msg = "Help please", booking: string | null = null) =>
    t
      .as("authenticated", who)
      .then(() => t.one("select public.submit_support_request($1, 'Payments', $2, $3) as r", [kind, msg, booking]));

  it("saves, links to own bookings only, validates and rate limits", async () => {
    await send(RENTER);
    const id = await book(t);
    await confirm(t, id);
    await send(RENTER, "problem", "Item was dirty", id);
    await t.as("authenticated", OTHER);
    await t.fails("select public.submit_support_request('problem', 'x', 'y', $1)", /booking_not_found/, [id]);
    await t.as("authenticated", RENTER);
    await t.fails("select public.submit_support_request('nope', 'x', 'y')", /invalid_request/);
    await t.fails("select public.submit_support_request('contact', 'x', '  ')", /invalid_request/);
    await t.as("superuser");
    await t.db.query("update public.platform_config set support_rate_limit_per_hour = 2");
    await t.as("authenticated", RENTER);
    await t.fails("select public.submit_support_request('contact', 'x', 'again')", /rate_limited/);
    await t.as("authenticated");
    await t.fails("select public.submit_support_request('contact', 'x', 'y')", /unauthorized/);
    await t.as("superuser");
    const rows = await t.db.query("select * from public.support_requests");
    expect(rows.rows).toHaveLength(2);
  });

  it("emails only when support_email is set, then releases failures", async () => {
    await send(RENTER);
    await t.as("service_role");
    expect(await t.one<unknown[]>("select public.claim_support_emails() as r")).toHaveLength(0);
    await t.as("superuser");
    await t.db.query("update public.platform_config set support_email = 'help@example.com'");
    await t.as("service_role");
    const first = await t.one<{ id: string; to: string }[]>("select public.claim_support_emails() as r");
    expect(first).toMatchObject([{ to: "help@example.com" }]);
    expect(await t.one<unknown[]>("select public.claim_support_emails() as r")).toHaveLength(0);
    await t.db.query("select public.mark_support_email($1, false)", [first[0]!.id]);
    expect(await t.one<unknown[]>("select public.claim_support_emails() as r")).toHaveLength(1);
    await t.as("authenticated", RENTER);
    await t.fails("select public.claim_support_emails()", /forbidden|permission denied/);
  });

  it("users read only their own requests", async () => {
    await send(RENTER);
    await t.as("authenticated", OTHER);
    expect((await t.db.query("select * from public.support_requests")).rows).toHaveLength(0);
  });
});

describe("account deletion", () => {
  it("is blocked while a rental is open, then anonymizes and keeps the booking", async () => {
    const id = await book(t);
    await confirm(t, id);
    await t.as("authenticated", RENTER);
    const state = await t.one<{ canDelete: boolean; blockers: { rentals: number } }>(
      "select public.my_deletion_blockers() as r",
    );
    expect(state).toMatchObject({ canDelete: false, blockers: { rentals: 1 } });
    await t.fails("select public.delete_my_account()", /deletion_blocked/);

    await t.as("superuser");
    await t.db.query("alter table public.bookings disable trigger user");
    await t.db.query("update public.bookings set status = 'completed', completed_at = now() where id = $1", [id]);
    await t.db.query("alter table public.bookings enable trigger user");
        await t.db.exec(`insert into public.saved_listings (user_id, listing_id)
      select '${RENTER}', id from public.listings limit 1`);
    await t.as("authenticated", RENTER);
    expect((await t.one<{ canDelete: boolean }>("select public.my_deletion_blockers() as r")).canDelete).toBe(true);
    await t.one("select public.delete_my_account() as r");
    await t.fails("select public.delete_my_account()", /account_deleted/);

    await t.as("superuser");
    const p = (await t.db.query<{ first_name: string; last_name: string | null; city: string | null; deleted_at: string | null }>(
      "select first_name, last_name, city, deleted_at from public.profiles where id = $1",
      [RENTER],
    )).rows[0]!;
    expect(p).toMatchObject({ first_name: "Deleted", last_name: null, city: null });
    expect(p.deleted_at).not.toBeNull();
    expect((await t.db.query("select * from public.bookings where id = $1", [id])).rows).toHaveLength(1);
    expect((await t.db.query("select * from public.saved_listings")).rows).toHaveLength(0);
  });

  it("owner: open payouts block; deletion archives listings", async () => {
    const id = await book(t);
    await confirm(t, id);
    await t.as("superuser");
    await t.db.query("alter table public.bookings disable trigger user");
    await t.db.query("update public.bookings set status = 'completed', completed_at = now() where id = $1", [id]);
    await t.db.query("alter table public.bookings enable trigger user");
    await t.db.query(
      "insert into public.owner_deductions (owner_id, kind, amount_cents, remaining_cents) values ($1, 'cancellation_fee', 100, 100)",
      [OWNER],
    );
    await t.as("authenticated", OWNER);
    const blocked = await t.one<{ blockers: { payouts: number } }>("select public.my_deletion_blockers() as r");
    expect(blocked.blockers.payouts).toBeGreaterThan(0);
    await t.fails("select public.delete_my_account()", /deletion_blocked/);
    await t.as("superuser");
    await t.db.query("update public.owner_deductions set status = 'settled', remaining_cents = 0");
    await t.as("authenticated", OWNER);
    await t.one("select public.delete_my_account() as r");
    await t.as("superuser");
    expect((await t.db.query<{ status: string }>("select status from public.listings")).rows[0]!.status).toBe("archived");
  });
});
