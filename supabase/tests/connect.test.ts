// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Phase 6a Connect on the real migrations (PGlite): account.updated application (dedupe, stale,
 * unknown account), payouts off pauses listings and queues one owner email, payouts on resumes
 * only those, owner pauses stay, paused listings refuse bookings and bids, RLS on the account row.
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const RENTER = "00000000-0000-4000-8000-00000000000b";
const OTHER = "00000000-0000-4000-8000-00000000000c";
const LIVE = "40000000-0000-4000-8000-000000000001";
const OWNER_PAUSED = "40000000-0000-4000-8000-000000000002";
const DRAFT = "40000000-0000-4000-8000-000000000003";
const AUCTION = "80000000-0000-4000-8000-000000000001";
const ACCT = "acct_owner1";

let db: PGlite;
let snapshot: File | Blob;

beforeAll(async () => {
  const seed = new PGlite();
  await seed.exec(readFileSync(join(__dirname, "supabase-shim.sql"), "utf8"));
  for (const file of readdirSync(join(root, "migrations"))
    .filter((f) => !f.includes("_extension_"))
    .sort()) {
    await seed.exec(readFileSync(join(root, "migrations", file), "utf8"));
  }
  snapshot = await seed.dumpDataDir("none");
  await seed.close();
});

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${OWNER}', 'owner@example.com', now()), ('${RENTER}', 'renter@example.com', now()),
      ('${OTHER}', 'other@example.com', now());
    update public.profiles set first_name = 'Pat', last_name = 'Lee', city = 'Dundee',
      postal_code = '60118', accepted_terms_version = '2026-11';
    insert into public.listings (id, owner_id, title, status, approx_area, bidding_enabled) values
      ('${LIVE}', '${OWNER}', 'Folding tables', 'published', 'Dundee', true),
      ('${OWNER_PAUSED}', '${OWNER}', 'Ladder', 'paused', 'Dundee', false),
      ('${DRAFT}', '${OWNER}', 'Drill', 'draft', 'Dundee', false);
    insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ('${LIVE}', 500, 2);
    insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled)
      values ('${LIVE}', 'Near Memorial Park', false);
    insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity, starting_price_cents,
        starts_at, ends_at, original_ends_at, pickup_cutoff)
      values ('${AUCTION}', '${LIVE}', '${OWNER}', '2099-03-20', '2099-03-22', 1, 300, now() - interval '1 hour',
        now() + interval '1 day', now() + interval '1 day', now() + interval '2 days');
    insert into public.owner_payout_accounts (owner_id, stripe_account_id, details_submitted, payouts_enabled,
        stripe_synced_at)
      values ('${OWNER}', '${ACCT}', true, true, now() - interval '1 hour');
  `);
});

afterEach(async () => {
  await db.close();
});

async function as(role: "superuser" | "service_role" | "authenticated" | "anon", sub?: string) {
  if (role === "superuser") {
    await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
    return;
  }
  const claims = JSON.stringify(sub ? { role, sub } : { role });
  await db.exec(`reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function one<T = any>(q: string, params: unknown[] = []) {
  return (await db.query<{ r: T }>(q, params)).rows[0]!.r;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function sql<T = any>(q: string, params: unknown[] = []) {
  await as("superuser");
  return (await db.query<T>(q, params)).rows;
}

const code = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: Error) => e.message.trim(),
  );

type Update = { payouts?: boolean; details?: boolean; event?: string | null; at?: string; account?: string };
async function update(u: Update = {}) {
  await as("service_role");
  return one(
    `select public.apply_connect_account_update(p_account_id => $1, p_details_submitted => $2,
       p_payouts_enabled => $3, p_charges_enabled => false, p_requirements_due => '[]'::jsonb,
       p_observed_at => coalesce($4::timestamptz, now()), p_event_id => $5, p_event_type => 'account.updated') as r`,
    [u.account ?? ACCT, u.details ?? true, u.payouts ?? true, u.at ?? null, u.event === undefined ? "evt_1" : u.event],
  );
}

const statuses = async () =>
  Object.fromEntries(
    (await sql<{ id: string; status: string; paused_reason: string | null }>(
      "select id, status, paused_reason from public.listings order by id",
    )).map((r) => [r.id, `${r.status}${r.paused_reason ? `/${r.paused_reason}` : ""}`]),
  );

async function bookAsService() {
  await as("service_role");
  return code(
    one(
      `select public.create_booking(renter => $1, target => $2, start_date => '2099-03-10',
         end_date => '2099-03-11', quantity => 1, handoff => 'pickup',
         amounts => '{"rentalCents":500,"discountCents":0,"serviceFeeCents":50,"deliveryCents":0,"installationCents":0,"protectionCents":0,"taxCents":0,"totalCents":550,"holdCents":0}'::jsonb,
         quote => '{}'::jsonb, protection => false, installation => false, delivery_type => null,
         delivery_street => null, delivery_unit => null, delivery_postal_code => null,
         drop_off_slot => null, return_slot => null, pickup_window => null, return_window => null,
         p_pricing_inputs => '{"dailyRateCents":500,"discountTiers":[]}'::jsonb) as r`,
      [RENTER, LIVE],
    ),
  );
}

async function bid(amount: number) {
  await as("authenticated", RENTER);
  return code(one("select public.place_bid($1, $2) as r", [AUCTION, amount]));
}

describe("payouts disabled", () => {
  it("pauses published listings, queues one owner email and leaves bookings alone", async () => {
    expect(await bookAsService()).toBe("ok");
    const res = await update({ payouts: false });
    expect(res).toMatchObject({ outcome: "updated", ownerId: OWNER, payoutsEnabled: false, changed: true, paused: 1 });
    expect(await statuses()).toEqual({
      [LIVE]: "paused/payouts_disabled",
      [OWNER_PAUSED]: "paused/owner",
      [DRAFT]: "draft",
    });
    expect(await sql("select kind, recipient_id, recipient_role, booking_id from public.notification_emails")).toEqual([
      { kind: "payouts_disabled", recipient_id: OWNER, recipient_role: "owner", booking_id: null },
    ]);
    expect(await sql("select status from public.bookings")).toEqual([{ status: "pending_payment" }]);

    // A second "still disabled" event changes nothing and queues no second email.
    expect(await update({ payouts: false, event: "evt_2" })).toMatchObject({ outcome: "updated", changed: false });
    expect(await sql("select count(*)::int as n from public.notification_emails")).toEqual([{ n: 1 }]);
  });

  it("paused listings reject new bookings and bids", async () => {
    expect(await bid(300)).toBe("ok");
    await update({ payouts: false });
    expect(await bookAsService()).toBe("listing_not_found");
    expect(await bid(400)).toBe("auction_not_found");
  });

  it("the owner email is claimable with the owner's address", async () => {
    await update({ payouts: false });
    await as("service_role");
    expect(await one("select public.claim_notification_emails(10) as r")).toEqual([
      expect.objectContaining({
        kind: "payouts_disabled",
        recipientRole: "owner",
        to: "owner@example.com",
        firstName: "Pat",
        pausedListings: 1,
      }),
    ]);
  });
});

describe("payouts restored", () => {
  it("resumes only payout pauses; owner pauses stay paused", async () => {
    await update({ payouts: false });
    const res = await update({ payouts: true, event: "evt_2" });
    expect(res).toMatchObject({ outcome: "updated", changed: true, resumed: 1 });
    expect(await statuses()).toEqual({ [LIVE]: "published", [OWNER_PAUSED]: "paused/owner", [DRAFT]: "draft" });
    expect(await bid(300)).toBe("ok");
  });

  it("an owner can't resume their own pause while payouts are off", async () => {
    await update({ payouts: false });
    await as("authenticated", OWNER);
    expect(await code(one("select public.listing_set_paused($1, false) as r", [OWNER_PAUSED]))).toBe(
      "connect_required",
    );
  });
});

describe("listing_set_paused vs payouts_disabled", () => {
  const resume = async () => {
    await as("authenticated", OWNER);
    return code(one("select public.listing_set_paused($1, false) as r", [LIVE]));
  };

  it("an owner can't resume a payouts_disabled pause, even if the account row reads enabled", async () => {
    await update({ payouts: false });
    expect(await resume()).toBe("connect_required");
    await sql("update public.owner_payout_accounts set payouts_enabled = true where owner_id = $1", [OWNER]);
    expect(await resume()).toBe("connect_required");
    expect((await statuses())[LIVE]).toBe("paused/payouts_disabled");
  });

  it("pausing then resuming doesn't get around it while payouts are off", async () => {
    await update({ payouts: false });
    await as("authenticated", OWNER);
    await code(one("select public.listing_set_paused($1, true) as r", [LIVE]));
    expect(await resume()).toBe("connect_required");
    expect(await bookAsService()).not.toBe("ok");
  });
});

describe("event handling", () => {
  it("deduplicates by event id, ignores older states and unknown accounts", async () => {
    await update({ payouts: false });
    expect(await update({ payouts: true })).toEqual({ outcome: "duplicate" });
    expect(await update({ payouts: true, event: "evt_old", at: "2020-01-01T00:00:00Z" })).toMatchObject({
      outcome: "stale",
    });
    expect((await statuses())[LIVE]).toBe("paused/payouts_disabled");
    expect(await update({ account: "acct_nobody", event: "evt_3" })).toEqual({ outcome: "unknown_account" });
    expect(await sql("select id, outcome from public.stripe_events order by id")).toEqual([
      { id: "evt_1", outcome: "updated" },
      { id: "evt_3", outcome: "unknown_account" },
      { id: "evt_old", outcome: "stale" },
    ]);
  });

  it("record_payout_account is idempotent: the first account wins", async () => {
    await as("service_role");
    expect(await one("select public.record_payout_account($1, 'acct_second') as r", [OWNER])).toMatchObject({
      accountId: ACCT,
    });
    expect(await one("select public.record_payout_account($1, 'acct_other') as r", [OTHER])).toMatchObject({
      accountId: "acct_other",
      payoutsEnabled: false,
    });
  });
});

describe("access", () => {
  it("owners read only their own payout row; clients can't write or call the service functions", async () => {
    await as("authenticated", OWNER);
    expect((await db.query("select stripe_account_id from public.owner_payout_accounts")).rows).toEqual([
      { stripe_account_id: ACCT },
    ]);
    await expect(
      db.query("update public.owner_payout_accounts set payouts_enabled = false"),
    ).rejects.toThrow(/permission denied/);
    await as("authenticated", OTHER);
    expect((await db.query("select 1 from public.owner_payout_accounts")).rows).toEqual([]);
    for (const q of [
      `select public.owner_payouts_changed('${OWNER}', false)`,
      `select public.apply_connect_account_update('${ACCT}', true, false, false)`,
      `select public.payout_account_for('${OWNER}')`,
    ]) {
      await expect(db.query(q)).rejects.toThrow(/permission denied/);
    }
    await as("anon");
    await expect(db.query("select 1 from public.owner_payout_accounts")).rejects.toThrow(/permission denied/);
  });
});
