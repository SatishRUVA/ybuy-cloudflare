// @vitest-environment node
import { LISTING, OWNER, OTHER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";

/** Phase 13a: staff roles, signed AAL2/re-auth claims, limits, approvals, append-only audit,
 * account/listing statuses and auction rule snapshots. */
const ADMIN = "00000000-0000-4000-8000-000000000020";
const SUPER = "00000000-0000-4000-8000-000000000021";
const SUPER2 = "00000000-0000-4000-8000-000000000022";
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
    ('${ADMIN}', 'admin@ybuy.test', now()), ('${SUPER}', 'super@ybuy.test', now()),
    ('${SUPER2}', 'super2@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values
    ('${ADMIN}', 'admin', 'active'), ('${SUPER}', 'super_admin', 'active'),
    ('${SUPER2}', 'super_admin', 'active')`);
});

afterEach(async () => {
  await t.db.close();
});

type StaffOptions = { aal?: string; ageMinutes?: number };
async function asStaff(id: string, opts: StaffOptions = {}) {
  await t.as("authenticated", id);
  const claims = {
    role: "authenticated",
    sub: id,
    aal: opts.aal ?? "aal2",
    amr: [
      { method: "password", timestamp: nowSec() },
      { method: "totp", timestamp: nowSec() - (opts.ageMinutes ?? 0) * 60 },
    ],
  };
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
}

const rpc = <T = Record<string, unknown>>(expr: string, params: unknown[] = []) =>
  t.one<T>(`select ${expr} as r`, params);
const row = async <T>(sql: string, params: unknown[] = []) =>
  (await t.db.query<T>(sql, params)).rows[0]!;
const scalar = async <T>(sql: string, params: unknown[] = []) =>
  (await row<{ r: T }>(sql, params)).r;

const asRoot = () => t.as("superuser");
const auditCount = async (action?: string) => {
  await asRoot();
  return t.one<number>(
    `select count(*)::int as r from public.admin_audit_log ${action ? "where action = $1" : ""}`,
    action ? [action] : [],
  );
};

it("is_staff requires an active staff row and the signed AAL2 claim", async () => {
  await asStaff(ADMIN);
  expect(await rpc("public.is_staff()")).toBe(true);
  expect(await rpc("public.is_super_admin()")).toBe(false);
  expect(await rpc<{ role: string }>("public.staff_me()")).toMatchObject({ role: "admin" });
  await asStaff(ADMIN, { aal: "aal1" });
  expect(await rpc("public.is_staff()")).toBe(false);
  await asStaff(OTHER);
  expect(await rpc("public.is_staff()")).toBe(false);
  await asRoot();
  await t.db.query("update public.staff_members set status = 'disabled' where user_id = $1", [ADMIN]);
  await asStaff(ADMIN);
  expect(await rpc("public.is_staff()")).toBe(false);
});

it("logs refusals with request headers, including non-staff and AAL1", async () => {
  await t.as("authenticated", OTHER);
  await t.db.query("select set_config('request.headers', $1, false)", [
    JSON.stringify({ "x-forwarded-for": "203.0.113.9", "user-agent": "test-agent", "x-request-id": "req-1" }),
  ]);
  expect(
    await rpc("public.staff_authorize_refund(100, 'booking', 'bk-1', 'test refund')"),
  ).toMatchObject({ ok: false, code: "forbidden" });
  await asStaff(ADMIN, { aal: "aal1" });
  expect(
    await rpc("public.staff_authorize_refund(100, 'booking', 'bk-1', 'test refund')"),
  ).toMatchObject({ ok: false, code: "mfa_required" });
  await asRoot();
  expect(await auditCount("refund_authorized")).toBe(2);
  expect(
    await row<{ result: string; ip: string; user_agent: string; request_id: string }>(
      `select result, ip, user_agent, request_id from public.admin_audit_log
        where action = 'refund_authorized' order by id limit 1`,
    ),
  ).toMatchObject({ result: "refused", ip: "203.0.113.9", user_agent: "test-agent", request_id: "req-1" });
});

it("the audit log is insert-only and staff see only their own rows", async () => {
  await asStaff(ADMIN);
  await t.fails("update public.admin_audit_log set reason = 'x'", /denied/);
  await t.fails("delete from public.admin_audit_log", /denied/);
  await t.fails("insert into public.admin_audit_log (action, module, result) values ('x', 'y', 'ok')", /denied/);
  await rpc("public.staff_authorize_refund(100, 'booking', 'bk-1', 'own action')");
  await asRoot();
  await t.fails("delete from public.admin_audit_log", /append-only/);
  await asStaff(SUPER);
  await rpc("public.staff_authorize_refund(100, 'booking', 'bk-2', 'other action')");
  await asStaff(ADMIN);
  const visible = await rpc<Array<{ action: string }>>(
    "coalesce((select jsonb_agg(a.action) from public.admin_audit_log a), '[]'::jsonb)",
  );
  expect(visible).toEqual(["refund_authorized"]);
  await asStaff(SUPER);
  expect(
    await rpc<Array<unknown>>("coalesce((select jsonb_agg(a.action) from public.admin_audit_log a), '[]'::jsonb)"),
  ).toHaveLength(2);
});

it("re-auth uses the TOTP timestamp and the configurable window", async () => {
  await asStaff(ADMIN, { ageMinutes: 11 });
  expect(await rpc("public.staff_reauth_ok()")).toBe(false);
  expect(
    await rpc("public.staff_authorize_refund(100, 'booking', 'bk-1', 'stale code')"),
  ).toMatchObject({ ok: false, code: "reauth_required" });
  await asRoot();
  await t.db.query("update public.platform_config set staff_reauth_minutes = 20");
  await asStaff(ADMIN, { ageMinutes: 11 });
  expect(await rpc("public.staff_reauth_ok()")).toBe(true);
  expect(
    await rpc("public.staff_authorize_refund(100, 'booking', 'bk-1', 'fresh code')"),
  ).toMatchObject({ ok: true, allowed: true });
});

it("an over-limit refund creates an approval request instead of moving money", async () => {
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_authorize_refund(100000, 'booking', 'bk-1', 'within limit')"),
  ).toMatchObject({ ok: true, allowed: true });
  const over = await rpc<{ code: string; requestId: string }>(
    "public.staff_authorize_refund(100001, 'booking', 'bk-2', 'over limit')",
  );
  expect(over).toMatchObject({ ok: false, allowed: false, code: "needs_approval" });
  await asRoot();
  expect(
    await row<{ kind: string; cents: number; status: string }>(
      `select kind, requested_cents as cents, status from public.approval_requests where id = $1`,
      [over.requestId],
    ),
  ).toMatchObject({ kind: "refund", cents: 100001, status: "pending" });
  expect(await auditCount("refund_approval_requested")).toBe(1);
  await asStaff(SUPER);
  expect(
    await rpc("public.staff_authorize_refund(999999, 'booking', 'bk-3', 'super has no limit')"),
  ).toMatchObject({ ok: true, allowed: true, unlimited: true });
});

it("the daily limit includes earlier approval requests", async () => {
  await asRoot();
  await t.db.query(
    "update public.staff_members set refund_limit_cents = 5000, refund_daily_limit_cents = 15000 where user_id = $1",
    [ADMIN],
  );
  await asStaff(ADMIN);
  expect(
    await rpc("public.staff_authorize_refund(5000, 'booking', 'bk-1', 'first')"),
  ).toMatchObject({ allowed: true });
  expect(
    await rpc("public.staff_authorize_refund(15000, 'booking', 'bk-2', 'second')"),
  ).toMatchObject({ code: "needs_approval" });
  expect(
    await rpc("public.staff_authorize_refund(100, 'booking', 'bk-3', 'third')"),
  ).toMatchObject({ code: "needs_approval" });
});

it("only a re-authenticated super admin decides an approval, once, and not their own", async () => {
  await asRoot();
  const { id } = await row<{ id: string }>(
    `insert into public.approval_requests (kind, entity_type, entity_id, requested_cents, requested_by, reason)
     values ('refund', 'booking', 'bk-1', 50000, '${ADMIN}', 'over limit') returning id`,
  );
  // A supervisor (stored 'admin') decides only agents' refund requests within their limit.
  await asStaff(ADMIN);
  expect(await rpc(`public.staff_decide_approval('${id}', true, 'approve')`)).toMatchObject({
    ok: false,
    code: "needs_admin",
  });
  await asStaff(SUPER, { ageMinutes: 11 });
  expect(await rpc(`public.staff_decide_approval('${id}', true, 'approve')`)).toMatchObject({
    ok: false,
    code: "reauth_required",
  });
  await asStaff(SUPER);
  expect(await rpc(`public.staff_decide_approval('${id}', true, 'approved after review')`)).toMatchObject({
    ok: true,
    status: "approved",
  });
  expect(await rpc(`public.staff_decide_approval('${id}', false, 'again')`)).toMatchObject({
    ok: false,
    code: "not_pending_or_own",
  });
  await asRoot();
  const own = await row<{ id: string }>(
    `insert into public.approval_requests (kind, entity_type, entity_id, requested_cents, requested_by, reason)
     values ('refund', 'booking', 'bk-2', 50000, '${SUPER}', 'own request') returning id`,
  );
  await asStaff(SUPER);
  expect(await rpc(`public.staff_decide_approval('${own.id}', true, 'own')`)).toMatchObject({
    ok: false,
    code: "not_pending_or_own",
  });
});

it("nobody changes their own access or limits", async () => {
  await asStaff(SUPER);
  expect(await rpc(`public.staff_set_role_status('${SUPER}', 'admin', 'active', 'downgrade')`)).toMatchObject({
    ok: false,
    code: "staff_self_change",
  });
  expect(await rpc(`public.staff_set_refund_limit('${SUPER}', 100, 200, 'change')`)).toMatchObject({
    ok: false,
    code: "forbidden_or_invalid",
  });
});

it("the last active Super Admin cannot lock the team out", async () => {
  await asStaff(SUPER2);
  expect(await rpc(`public.staff_set_role_status('${SUPER}', 'admin', 'active', 'reorg')`)).toMatchObject({
    ok: true,
    role: "admin",
  });
  // SUPER2 is now the only active Super Admin and cannot disable or demote themselves.
  expect(await rpc(`public.staff_set_role_status('${SUPER2}', 'admin', 'active', 'reorg')`)).toMatchObject({
    ok: false,
    code: "staff_self_change",
  });
  await asRoot();
  await t.fails(`delete from public.staff_members where user_id = '${SUPER2}'`, /use staff_set_role_status/);
});

it("disabling staff revokes their sessions; enabling lifts the ban", async () => {
  await asStaff(SUPER);
  expect(await rpc(`public.staff_set_role_status('${ADMIN}', null, 'disabled', 'ticket-42')`)).toMatchObject({
    ok: true,
    status: "disabled",
  });
  await asRoot();
  expect(
    await scalar<boolean>("select banned_until is not null as r from auth.users where id = $1", [ADMIN]),
  ).toBe(true);
  await asStaff(ADMIN);
  expect(await rpc("public.is_staff()")).toBe(false);
  await asStaff(SUPER);
  expect(await rpc(`public.staff_set_role_status('${ADMIN}', null, 'active', 'ticket-43')`)).toMatchObject({
    ok: true,
    status: "active",
  });
  await asRoot();
  expect(
    await scalar<boolean>("select banned_until is null as r from auth.users where id = $1", [ADMIN]),
  ).toBe(true);
});

it("default and changed refund limits come from config and stay ordered", async () => {
  await asRoot();
  const id = "00000000-0000-4000-8000-000000000023";
  await t.db.query("insert into auth.users (id, email) values ($1, 'limits@ybuy.test')", [id]);
  await t.db.query(
    `insert into public.staff_members (user_id, role, status) values ($1, 'admin', 'active')`,
    [id],
  );
  expect(
    await row<{ per: number; daily: number }>(
      `select refund_limit_cents as per, refund_daily_limit_cents as daily from public.staff_members where user_id = $1`,
      [id],
    ),
  ).toMatchObject({ per: 100000, daily: 500000 });
  await t.db.query(
    "update public.platform_config set default_admin_refund_limit_cents = 30000, default_admin_refund_daily_limit_cents = 600000",
  );
  const id2 = "00000000-0000-4000-8000-000000000024";
  await t.db.query("insert into auth.users (id, email) values ($1, 'limits2@ybuy.test')", [id2]);
  await t.db.query(
    `insert into public.staff_members (user_id, role, status) values ($1, 'admin', 'active')`,
    [id2],
  );
  expect(
    await scalar<number>("select refund_limit_cents as r from public.staff_members where user_id = $1", [id2]),
  ).toBe(30000);
  await asStaff(SUPER);
  expect(await rpc(`public.staff_set_refund_limit('${id}', 5000, 1000, 'bad limits')`)).toMatchObject({
    ok: false,
    code: "forbidden_or_invalid",
  });
  expect(await rpc(`public.staff_set_refund_limit('${id}', 1000, 5000, 'ordered')`)).toMatchObject({
    ok: true,
  });
});

it("records successful staff sign-ins and enforces the configured rate limit", async () => {
  await asStaff(ADMIN);
  expect(await rpc("public.staff_record_sign_in('session-1')")).toMatchObject({ ok: true });
  await asRoot();
  expect(
    await scalar<number>("select count(*)::int as r from public.staff_sign_in_history where user_id = $1", [ADMIN]),
  ).toBe(1);
  expect(
    await scalar<boolean>("select last_sign_in_at is not null as r from public.staff_members where user_id = $1", [ADMIN]),
  ).toBe(true);
  await t.db.query("update public.platform_config set staff_login_rate_limit = 1");
  await asStaff(ADMIN);
  expect(await rpc("public.staff_record_sign_in('session-2')")).toMatchObject({
    ok: false,
    code: "too_many_attempts",
  });
  await asStaff(ADMIN);
  expect(await rpc<Array<unknown>>("public.staff_list_sign_ins()")).toEqual([]);
  await asStaff(SUPER);
  expect(await rpc<Array<unknown>>("public.staff_list_sign_ins()")).toHaveLength(1);
});

it("account status changes need a reason and re-auth, and never target yourself", async () => {
  await asStaff(ADMIN);
  expect(await rpc(`public.staff_set_account_status('${OTHER}', 'suspended', null, null)`)).toMatchObject({
    ok: false,
    code: "reason_required",
  });
  expect(await rpc(`public.staff_set_account_status('${ADMIN}', 'restricted', 'self', null)`)).toMatchObject({
    ok: false,
    code: "self_not_allowed",
  });
  expect(await rpc(`public.staff_set_account_status('${OTHER}', 'banned', 'fraud', null)`)).toMatchObject({
    ok: false,
    code: "forbidden",
  });
  expect(
    await rpc(`public.staff_set_account_status('${OTHER}', 'suspended', 'safety review', null)`),
  ).toMatchObject({ ok: true });
  await asRoot();
  expect(await scalar<string>("select status::text as r from public.account_restrictions where user_id = $1", [OTHER])).toBe("suspended");
  expect(
    await scalar<boolean>("select banned_until is not null as r from auth.users where id = $1", [OTHER]),
  ).toBe(true);
  await asStaff(SUPER);
  expect(await rpc(`public.staff_set_account_status('${OTHER}', 'banned', 'chargeback fraud', null)`)).toMatchObject({
    ok: true,
  });
  expect(await rpc(`public.staff_set_account_status('${OTHER}', 'active', 'cleared', null)`)).toMatchObject({
    ok: true,
  });
  await asRoot();
  expect(
    await scalar<boolean>("select banned_until is null as r from auth.users where id = $1", [OTHER]),
  ).toBe(true);
});

it("listing suspension keeps the prior status and owner-visible reason", async () => {
  await asStaff(ADMIN);
  expect(await rpc(`public.staff_listing_suspend('${LISTING}', 'photos show a different item')`)).toMatchObject({
    ok: true,
  });
  await asRoot();
  expect(
    await row<{ status: string; paused: string; note: string; from: string }>(
      `select status::text as status, paused_reason as paused, review_note as note, suspended_from::text as "from"
         from public.listings where id = $1`,
      [LISTING],
    ),
  ).toMatchObject({ status: "suspended", paused: "suspended", note: "photos show a different item", from: "published" });
  await asRoot();
  await t.db.query(
    "update public.listings set approx_lat = 41.2565, approx_lng = -95.9345, approx_area = 'Omaha, NE' where id = $1",
    [LISTING],
  );
  await t.db.query(
    "insert into public.listing_photos (listing_id, storage_path, position) values ($1, 'test/photo-1.jpg', 0) on conflict do nothing",
    [LISTING],
  );
  await asStaff(ADMIN);
  expect(await rpc(`public.staff_listing_restore('${LISTING}', 'appeal accepted')`)).toMatchObject({
    ok: true,
    status: "published",
  });
  await asRoot();
  await t.db.query(
    "insert into public.staff_members (user_id, role, status) values ($1, 'admin', 'active')",
    [OWNER],
  );
  await asStaff(OWNER);
  expect(await rpc(`public.staff_listing_suspend('${LISTING}', 'own listing')`)).toMatchObject({
    ok: false,
    code: "invalid_suspension",
  });
});

it("auction rules are snapshotted at open and survive config changes", async () => {
  await asRoot();
  const auction = await row<{ id: string }>(
    `insert into public.auctions (listing_id, owner_id, start_date, end_date, quantity,
       starting_price_cents, starts_at, ends_at, original_ends_at, pickup_cutoff)
     values ($1, $2, current_date + 3, current_date + 4, 1, 500, now(), now() + interval '1 day',
             now() + interval '1 day', now() + interval '2 days') returning id`,
    [LISTING, OWNER],
  );
  const before = await rpc<Record<string, unknown>>(`public.auction_rules('${auction.id}')`);
  expect(before).toMatchObject({ maxBidsPerBidder: 3, stepCents: 50, visibility: "anonymous_top_3" });
  await t.db.query(
    `update public.platform_config set bid_step_bps = 1000, bid_step_min_cents = 100,
       auction_max_bids_per_bidder = 9, auction_visibility = 'public'`,
  );
  expect(await rpc<Record<string, unknown>>(`public.auction_rules('${auction.id}')`)).toEqual(before);
  await t.fails(
    `update public.auctions set rules_snapshot = '{"visibility":"public"}'::jsonb where id = '${auction.id}'`,
    /snapshotted at open/,
  );
});

it("the first Super Admin can only be seeded from the service role and is idempotent", async () => {
  await asStaff(SUPER);
  await t.fails(`select public.seed_super_admin('admin@ybuy.test')`, /permission denied/);
  await t.as("service_role");
  expect(await rpc("public.seed_super_admin('super@ybuy.test')")).toMatchObject({ ok: true, userId: SUPER });
  expect(await rpc("public.seed_super_admin('admin@ybuy.test')")).toMatchObject({
    ok: false,
    code: "super_admin_exists",
  });
  expect(await rpc("public.seed_super_admin('nobody@ybuy.test')")).toMatchObject({
    ok: false,
    code: "user_not_found",
  });
  await asRoot();
  await t.db.query("update public.staff_members set status = 'disabled'");
  await t.as("service_role");
  expect(await rpc("public.seed_super_admin('renter@example.com')")).toMatchObject({ ok: true, userId: RENTER });
  await asRoot();
  expect(
    await scalar<string>("select role as r from public.staff_members where user_id = $1", [RENTER]),
  ).toBe("super_admin");
});

it("exposes the editable rule defaults to the app", async () => {
  await t.as("authenticated", RENTER);
  expect(await rpc<Record<string, unknown>>("public.get_app_config()")).toMatchObject({
    security: { staffMfaRequired: true, reauthMinutes: 10, idleTimeoutMinutes: 30 },
    listing: {
      pricing: { ownerFeeBps: 0 },
      review: { newOwnerListings: 2, newOwnerValueCents: 30000 },
      bidding: {
        stepBps: 500,
        stepMinCents: 50,
        maxBidsPerBidder: 3,
        autoBidEnabled: true,
        visibility: "anonymous_top_3",
      },
    },
  });
});
