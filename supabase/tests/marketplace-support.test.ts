// @vitest-environment node
import { RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";

/** Phase 13f + 13i: marketplace/support RPC contracts, audit rows and super-only refusals. */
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
    ('${ADMIN}', 'marketplace-admin@ybuy.test', now()),
    ('${SUPER}', 'marketplace-super@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values
    ('${ADMIN}', 'admin', 'active'), ('${SUPER}', 'super_admin', 'active')`);
});

afterEach(async () => {
  await t.db.close();
});

async function asStaff(id: string, superAdmin = false) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: id,
      aal: "aal2",
      amr: [
        { method: "password", timestamp: nowSec() },
        { method: "totp", timestamp: nowSec() },
      ],
    }),
  ]);
  if (superAdmin) {
    expect(await t.one<string>("select public.staff_me() ->> 'role' as r")).toBe("super_admin");
  }
}

async function supportTicket() {
  await t.as("superuser");
  return t.one<string>(`insert into public.support_requests (user_id, kind, topic, message)
    values ($1, 'problem', 'Missing handoff', 'The pickup window did not appear.') returning id::text as r`, [RENTER]);
}

it("lists marketplace users and support/review modules with masked contact fields", async () => {
  await asStaff(ADMIN);
  const users = await t.one<{ ok: boolean; items: { emailMasked: string | null }[] }>(
    `select public.staff_users(p_query => null, p_status => null) as r`,
  );
  expect(users.ok).toBe(true);
  expect(users.items.length).toBeGreaterThan(0);
  expect(users.items.some((u) => String(u.emailMasked ?? "").includes("***"))).toBe(true);

  const inbox = await t.one<{ ok: boolean; items: unknown[] }>(`select public.staff_support_inbox('all') as r`);
  expect(inbox.ok).toBe(true);
  const reviews = await t.one<{ ok: boolean; items: unknown[] }>(`select public.staff_reviews('all') as r`);
  expect(reviews.ok).toBe(true);
});

it("assigns a support ticket and records an audited action", async () => {
  const ticket = await supportTicket();
  await asStaff(ADMIN);
  const result = await t.one<{ ok: boolean; action: string }>(
    `select public.staff_ticket_action($1, 'assign', 'Taking this case.', null, '{}'::jsonb) as r`,
    [ticket],
  );
  expect(result).toMatchObject({ ok: true, action: "assign" });

  await t.as("superuser");
  const assigned = await t.one<string>(
    `select assignee::text as r from public.support_requests where id = $1`, [ticket],
  );
  expect(assigned).toBe(ADMIN);
  const audits = await t.one<number>(
    `select count(*)::int as r from public.admin_audit_log
      where action = 'ticket_action' and entity_id = $1 and result = 'ok'`, [ticket],
  );
  expect(audits).toBeGreaterThan(0);
});

it("refuses an admin saving a reply and audits the refusal", async () => {
  await asStaff(ADMIN);
  const refused = await t.one<{ ok: boolean; code: string }>(
    `select public.staff_saved_reply_upsert(null::uuid, 'Refund reply', 'We refunded the charge.') as r`,
  );
  expect(refused).toEqual({ ok: false, code: "super_required" });

  await t.as("superuser");
  const audits = await t.one<number>(
    `select count(*)::int as r from public.admin_audit_log
      where action = 'saved_reply_upserted' and result = 'refused'`,
  );
  expect(audits).toBeGreaterThan(0);

  await asStaff(SUPER, true);
  const saved = await t.one<{ ok: boolean }>(
    `select public.staff_saved_reply_upsert(null::uuid, 'Refund reply', 'We refunded the charge.') as r`,
  );
  expect(saved.ok).toBe(true);
  const replies = await t.one<{ items: unknown[] }>(`select public.staff_saved_replies() as r`);
  expect(replies.items.length).toBe(1);
});
