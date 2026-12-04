// @vitest-environment node
import {
  LISTING,
  OWNER,
  OTHER,
  RENTER,
  buildSnapshot,
  book,
  confirm,
  isoDate,
  openDb,
  slot,
  type Db,
} from "./helpers/handoff-db";

/** Phase 13f: dashboard, list modules and marketplace actions. */
const ADMIN = "00000000-0000-4000-8000-000000000040";
const SUPER = "00000000-0000-4000-8000-000000000041";
const nowSec = () => Math.floor(Date.now() / 1000);

let snapshot: File | Blob;
let t: Db;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values
    ('${ADMIN}', 'admin13f@ybuy.test', now()), ('${SUPER}', 'super13f@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values
    ('${ADMIN}', 'admin', 'active'), ('${SUPER}', 'super_admin', 'active')`);
});

afterEach(async () => {
  await t.db.close();
});

type StaffOptions = { aal?: string; ageMinutes?: number };
async function asStaff(id: string, opts: StaffOptions = {}) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: id,
      aal: opts.aal ?? "aal2",
      amr: [
        { method: "password", timestamp: nowSec() },
        { method: "totp", timestamp: nowSec() - (opts.ageMinutes ?? 0) * 60 },
      ],
    }),
  ]);
}

const rpc = <T = Record<string, unknown>>(expr: string, params: unknown[] = []) =>
  t.one<T>(`select ${expr} as r`, params);
const auditCount = async (action: string) => {
  await t.as("superuser");
  return t.one<number>("select count(*)::int as r from public.admin_audit_log where action = $1", [action]);
};

async function pendingListing(id: string, title: string) {
  await t.as("superuser");
  await t.db.query(
    `insert into public.listings (id, owner_id, title, status, approx_area, timezone, item_value_cents)
     values ($1, $2, $3, 'pending_review', 'Dundee', 'UTC', 20000)`,
    [id, OWNER, title],
  );
}

it("refuses a non-staff and an AAL1 dashboard read and logs both", async () => {
  await t.as("authenticated", OTHER);
  expect(await rpc("public.admin_daily_stats(7)")).toMatchObject({ ok: false, code: "forbidden" });
  await asStaff(ADMIN, { aal: "aal1" });
  expect(await rpc("public.admin_daily_stats(7)")).toMatchObject({ ok: false, code: "mfa_required" });
  expect(await auditCount("dashboard_viewed")).toBe(2);
});

it("refreshes daily stats and returns camelCase dashboard rows", async () => {
  await t.as("service_role");
  expect(await rpc<number>("public.refresh_admin_daily_stats(7)")).toBeGreaterThan(0);
  await asStaff(ADMIN);
  const result = await rpc<{ ok: boolean; days: Array<{ day: string; gmvCents: number; bookingFunnel: object }> }>(
    "public.admin_daily_stats(7)",
  );
  expect(result.ok).toBe(true);
  expect(result.days.length).toBe(7);
  expect(result.days[0]!.gmvCents).toBe(0);
  expect(typeof result.days[0]!.bookingFunnel).toBe("object");
  expect(await auditCount("dashboard_viewed")).toBe(1);
});

it("returns masked, paged list modules with totals", async () => {
  await asStaff(SUPER);
  const users = await rpc<{ ok: boolean; total: number; items: Array<{ emailMasked: string }> }>(
    "public.staff_list_users(null, null, 20, 0)",
  );
  expect(users.ok).toBe(true);
  expect(users.total).toBeGreaterThan(0);
  expect(users.items[0]!.emailMasked).toMatch(/\*/);
  expect(users.items[0]!.emailMasked).not.toContain("@example.com");

  const listings = await rpc<{ ok: boolean; items: Array<{ publicCode: string; priceCents: number }> }>(
    "public.staff_list_listings('published', null, 20, 0)",
  );
  expect(listings.items.some((l) => l.publicCode.startsWith("LS-"))).toBe(true);
  expect(listings.items[0]!.priceCents).toBe(500);

  const bookings = await rpc<{ ok: boolean; total: number }>("public.staff_list_bookings(null, null, 20, 0)");
  const auctions = await rpc<{ ok: boolean; total: number }>("public.staff_list_auctions(null, null, 20, 0)");
  const owners = await rpc<{ ok: boolean; total: number }>("public.staff_list_owners(null, null, 20, 0)");
  expect(bookings.ok && auctions.ok && owners.ok).toBe(true);
});

it("approves and rejects pending listings through the privileged review functions", async () => {
  const approveId = "40000000-0000-4000-8000-0000000000f1";
  const rejectId = "40000000-0000-4000-8000-0000000000f2";
  await pendingListing(approveId, "Approve me");
  await pendingListing(rejectId, "Reject me");

  await asStaff(ADMIN);
  const approved = await rpc<{ ok: boolean; status: string }>(
    "public.staff_approve_listing($1, null)",
    [approveId],
  );
  expect(approved).toMatchObject({ ok: true });
  expect(["published", "paused"]).toContain(approved.status);
  const rejected = await rpc<{ ok: boolean; status: string; reviewNote: string }>(
    "public.staff_reject_listing($1, 'Photo does not show the item')",
    [rejectId],
  );
  expect(rejected).toMatchObject({ ok: true, status: "draft", reviewNote: "Photo does not show the item" });
  expect(await auditCount("listing_approved")).toBe(1);
  expect(await auditCount("listing_rejected")).toBe(1);
  await t.as("superuser");
  expect(
    await t.one<string>(
      `select action as r from public.listing_review_events where listing_id = $1 order by id desc limit 1`,
      [rejectId],
    ),
  ).toBe("rejected");
});

it("cancels a paid booking per policy with a logged reason and code", async () => {
  const bookingId = await book(t);
  await confirm(t, bookingId);
  await asStaff(ADMIN);
  const result = await rpc<{ ok: boolean; status: string; tier: string; refundCents: number }>(
    "public.staff_cancel_booking($1, 'renter', 'Customer changed plans', '654321')",
    [bookingId],
  );
  expect(result).toMatchObject({ ok: true, status: "cancelled", tier: "full" });
  expect(result.refundCents).toBeGreaterThan(0);
  await t.as("superuser");
  expect(
    await t.one<string>("select status::text as r from public.bookings where id = $1", [bookingId]),
  ).toBe("cancelled");
  expect(await auditCount("booking_cancelled")).toBe(1);

  const second = await book(t, { start: 8, end: 10 });
  await confirm(t, second);
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_cancel_booking($1, 'renter', 'No reason code supplied', null)", [second]),
  ).toMatchObject({ ok: false, code: "invalid_request" });
  expect(await auditCount("booking_cancelled")).toBe(2);
});

it("settles an unresolved handoff and moves a pickup window", async () => {
  const handoffId = await book(t, { start: 12, end: 14 });
  await confirm(t, handoffId);
  await t.as("superuser");
  await t.db.query("update public.bookings set status = 'unresolved' where id = $1", [handoffId]);
  await asStaff(ADMIN);
  const settled = await rpc<{ ok: boolean; status: string; refundCents: number }>(
    "public.staff_settle_handoff($1, 'owner', 'Owner did not arrive', '654321')",
    [handoffId],
  );
  expect(settled).toMatchObject({ ok: true, status: "no_show", party: "owner" });
  expect(settled.refundCents).toBeGreaterThan(0);

  const moveId = await book(t, { start: 16, end: 18 });
  await confirm(t, moveId);
  await asStaff(ADMIN);
  const moved = await rpc<{ ok: boolean; leg: string }>(
    "public.staff_move_pickup($1, 'pickup', $2, 'Customer requested a later slot', '654321')",
    [moveId, slot(16, 10)],
  );
  expect(moved).toMatchObject({ ok: true, leg: "pickup" });
  expect(await auditCount("handoff_settled")).toBe(1);
  expect(await auditCount("pickup_moved")).toBe(1);
});

it("pauses and resumes auctions with a guard on new bids", async () => {
  const auctionId = "40000000-0000-4000-8000-0000000000f3";
  await t.as("service_role");
  await t.db.query(
    `insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity,
       starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
     values ($1, $2, $3, $4, $5, 1, 500, now() - interval '1 hour', now() + interval '1 day',
             now() + interval '1 day', now() + interval '2 days')`,
    [auctionId, LISTING, OWNER, isoDate(0), isoDate(1)],
  );

  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_auction_action($1, 'pause', 'Report of suspicious bids', '654321')", [auctionId]),
  ).toMatchObject({ ok: true, outcome: "paused" });
  await t.as("service_role");
  await t.fails(
    `insert into public.bids (auction_id, bidder_id, amount_cents) values ($1, $2, 700)`,
    /auction paused by staff/,
    [auctionId, RENTER],
  );

  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_auction_action($1, 'resume', 'Review finished', '654321')", [auctionId]),
  ).toMatchObject({ ok: true, outcome: "resumed" });
  await t.as("service_role");
  await t.db.query(
    `insert into public.bids (auction_id, bidder_id, amount_cents) values ($1, $2, 700)`,
    [auctionId, RENTER],
  );
  expect(await auditCount("auction_action")).toBe(2);
});

it("keeps the portal flag and offer aliases after the later auction contract", async () => {
  const auctionId = "40000000-0000-4000-8000-0000000000f4";
  await t.as("service_role");
  await t.db.query(
    `insert into public.auctions (id, listing_id, owner_id, start_date, end_date, quantity,
       starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
     values ($1, $2, $3, $4, $5, 1, 500, now() - interval '1 hour', now() + interval '1 day',
             now() + interval '1 day', now() + interval '2 days')`,
    [auctionId, LISTING, OWNER, isoDate(0), isoDate(1)],
  );

  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_auction_action($1, 'flag', 'Reported by staff', '654321')", [auctionId]),
  ).toMatchObject({ ok: true, action: "flag", outcome: "flagged" });
  expect(
    await rpc("public.staff_auction_action($1, 'offer', 'Offer to next bidder', '654321')", [auctionId]),
  ).toMatchObject({ ok: true, action: "offer" });
  expect(await auditCount("auction_action")).toBe(2);
});
