// @vitest-environment node
import { OTHER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";

/** Phase 13j/13k: control-center staff RPCs and the reward ledger contracts. */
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
    ('${ADMIN}', 'admin13j@ybuy.test', now()), ('${SUPER}', 'super13j@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values
    ('${ADMIN}', 'admin', 'active'), ('${SUPER}', 'super_admin', 'active')`);
});

afterEach(async () => {
  await t.db.close();
});

async function asStaff(id: string, staff = true) {
  await t.as("authenticated", id);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({
      role: "authenticated",
      sub: id,
      aal: staff ? "aal2" : "aal1",
      amr: staff
        ? [{ method: "password", timestamp: nowSec() }, { method: "totp", timestamp: nowSec() }]
        : [{ method: "password", timestamp: nowSec() }],
    }),
  ]);
}

const rpc = <T = Record<string, unknown>>(expr: string, params: unknown[] = []) =>
  t.one<T>(`select ${expr} as r`, params);

const auditCount = async (action: string, result = "ok") => {
  await t.as("superuser");
  return t.one<number>(
    "select count(*)::int as r from public.admin_audit_log where action = $1 and result = $2",
    [action, result],
  );
};

async function enableRewards() {
  await t.as("superuser");
  await t.db.query(
    "update public.feature_flags set enabled = true, rollout_percent = 100 where key = 'rewards_enabled'",
  );
}

it("marks audited staff RPCs volatile so PostgREST permits audit writes", async () => {
  await t.as("superuser");
  const rows = await t.db.query<{ signature: string }>(`
    select p.oid::regprocedure::text as signature
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.provolatile <> 'v'
       and p.prosrc ~ '(staff_assert|write_admin_audit)'
  `);
  expect(rows.rows).toEqual([]);
});

it("refuses control-center reads for an admin and logs the refusal", async () => {
  await asStaff(ADMIN);
  expect(await rpc("public.staff_config_rows(null)")).toMatchObject({ ok: false, code: "forbidden" });
  expect(await rpc("public.staff_staff_list()")).toMatchObject({ ok: false, code: "forbidden" });
  expect(await rpc("public.staff_health()")).toMatchObject({ ok: false, code: "forbidden" });
  expect(await auditCount("config_rows_viewed", "refused")).toBe(1);
});

it("refuses a Super Admin changing their own access with the self-change code", async () => {
  await asStaff(SUPER);
  const result = await rpc(
    `public.staff_set_role_status(p_user => $1, p_role => 'admin',
       p_status => 'active', p_reason => 'downgrade')`,
    [SUPER],
  );
  expect(result).toMatchObject({ ok: false, code: "staff_self_change" });
  expect(await auditCount("staff_access_changed", "refused")).toBe(1);
});

it("returns config rows grouped from platform_config and config_versions", async () => {
  await asStaff(SUPER);
  const changed = await rpc(
    `public.config_set(p_key => 'value_of_100_points_cents',
       p_value => '120'::jsonb, p_reason => 'reward value review')`,
  );
  expect(changed).toMatchObject({ ok: true });
  const rows = await rpc<{
    items: Array<{ key: string; value: number; version: number; changedBy: string; group: string }>;
  }>("public.staff_config_rows('rewards')");
  const row = rows.items.find((item) => item.key === "value_of_100_points_cents");
  expect(row).toMatchObject({ value: 120, version: 1, changedBy: SUPER, group: "rewards" });
});

it("returns every configuration row and searches support settings without a cap", async () => {
  await asStaff(SUPER);
  type Rows = { items: Array<{ key: string; group: string }> };
  const all = await rpc<Rows>("public.staff_config_rows(null)");
  await t.as("superuser");
  const count = await t.one<number>(`select count(*)::int as r from information_schema.columns
    where table_schema = 'public' and table_name = 'platform_config'
      and column_name not in ('id', 'updated_at')`);
  expect(all.items).toHaveLength(count);
  await asStaff(SUPER);
  const support = await rpc<Rows>("public.staff_config_rows('support')");
  const supportKeys = all.items.filter((row) => row.key.startsWith("support_") || row.key.startsWith("callback_"));
  expect(supportKeys.length).toBeGreaterThanOrEqual(8);
  expect(support.items).toEqual(supportKeys);
  expect(support.items.map((row) => row.key)).toEqual(expect.arrayContaining([
    "support_hours", "support_holidays", "support_timezone", "support_phone",
    "callback_enabled", "callback_slots_per_window", "callback_window_minutes", "callback_business_days",
  ]));
  expect(support.items.every((row) => row.group === "support")).toBe(true);
  const platform = await rpc<Rows>("public.staff_config_rows('platform')");
  expect(platform.items).toEqual(all.items.filter((row) => row.group === "platform"));
  expect(platform.items.some((row) => row.key.startsWith("support_") || row.key.startsWith("callback_"))).toBe(false);
  const searched = await rpc<Rows>("public.staff_config_rows(null, 'support_hours')");
  expect(searched.items).toEqual([expect.objectContaining({ key: "support_hours", group: "support" })]);
  for (const group of new Set(all.items.map((row) => row.group))) {
    const grouped = await rpc<Rows>("public.staff_config_rows($1)", [group]);
    expect(grouped.items).toEqual(all.items.filter((row) => row.group === group));
  }
});

it("audits support changes and rejects invalid batches without partial writes", async () => {
  await asStaff(SUPER);
  expect(await rpc("public.staff_save_support_config('[]'::jsonb, 'correction')"))
    .toMatchObject({ ok: false, code: "invalid_request" });
  expect(await rpc("public.staff_save_support_config('{\"service_fee_bps\": 100}'::jsonb, 'correction')"))
    .toMatchObject({ ok: false, code: "invalid_request" });
  const invalid = await rpc("public.staff_save_support_config($1::jsonb, 'correction')", [
    JSON.stringify({ support_timezone: "UTC", callback_slots_per_window: 0 }),
  ]);
  expect(invalid).toMatchObject({ ok: false, code: "validation_failed" });
  const before = await rpc<{ items: Array<{ key: string; value: unknown }> }>("public.staff_config_rows('support')");
  expect(before.items.find((row) => row.key === "support_timezone")?.value).not.toBe("UTC");
  const saved = await rpc("public.staff_save_support_config($1::jsonb, 'correction')", [
    JSON.stringify({ support_timezone: "UTC", callback_slots_per_window: 2 }),
  ]);
  expect(saved).toMatchObject({ ok: true });
  expect(await auditCount("config_changed")).toBe(2);
  await asStaff(SUPER);
  const after = await rpc<{ items: Array<{ key: string; value: unknown }> }>("public.staff_config_rows('support')");
  expect(after.items.find((row) => row.key === "support_timezone")?.value).toBe("UTC");
  expect(after.items.find((row) => row.key === "callback_slots_per_window")?.value).toBe(2);
  await asStaff(ADMIN);
  expect(await rpc("public.staff_save_support_config('{}'::jsonb, 'correction')")).toMatchObject({ ok: false });
});

it("gates reward writes on rewards_enabled and audits the refusal", async () => {
  await asStaff(SUPER);
  expect(
    await rpc(
      `public.reward_award(p_user => $1, p_points => 100,
         p_reason => 'signup bonus', p_campaign => null)`,
      [RENTER],
    ),
  ).toMatchObject({ ok: false, code: "feature_disabled" });
  expect(await auditCount("reward_awarded", "refused")).toBe(1);
});

it("awards with an audit row and redeems at the configured point value", async () => {
  await enableRewards();
  await asStaff(SUPER);
  const awarded = await rpc<{ ok: boolean; balance: number }>(
    `public.reward_award(p_user => $1, p_points => 250,
       p_reason => 'support adjustment', p_campaign => null)`,
    [RENTER],
  );
  expect(awarded).toMatchObject({ ok: true, balance: 250 });
  expect(await auditCount("reward_awarded", "ok")).toBe(1);
  const ledger = await t.one<number>(
    "select count(*)::int as r from public.reward_ledger where user_id = $1 and points = 250",
    [RENTER],
  );
  expect(ledger).toBe(1);

  await asStaff(RENTER, false);
  const redeemed = await rpc<{ ok: boolean; costCents: number; redemptionId: string }>(
    "public.reward_redeem($1, 250)", [RENTER],
  );
  expect(redeemed.ok).toBe(true);
  expect(redeemed.costCents).toBe(250);
  expect(redeemed.redemptionId).toMatch(/^[0-9a-f-]{36}$/);
  await t.as("superuser");
  expect(await t.one<number>(
    "select points as r from public.reward_balances where user_id = $1", [RENTER],
  )).toBe(0);
});

it("holds suspicious points with a reason and code and reports reward state", async () => {
  await enableRewards();
  await t.as("superuser");
  await t.db.query(
    `insert into public.reward_campaigns (name, points, status)
     values ('Launch bonus', 500, 'active')`,
  );
  await asStaff(SUPER);
  await rpc(
    `public.reward_award(p_user => $1, p_points => 500,
       p_reason => 'launch campaign', p_campaign => 'Launch bonus')`,
    [RENTER],
  );
  const held = await rpc<{ ok: boolean; heldPoints: number }>(
    `public.staff_reward_hold(p_user => $1, p_points => 200,
       p_reason => 'Suspicious signup', p_code => 'suspicious_activity')`,
    [RENTER],
  );
  expect(held).toMatchObject({ ok: true, heldPoints: 200 });
  expect(await auditCount("reward_hold", "ok")).toBe(1);

  await asStaff(SUPER);
  const rewards = await rpc<{
    items: Array<{ userId: string; points: number; heldPoints: number; status: string; profileRoute: string }>;
    campaigns: Array<{ name: string; costCents: number }>;
    summary: { pointsIssued: number; abuseHolds: number };
  }>("public.staff_rewards('renter')");
  expect(rewards.items.find((item) => item.userId === RENTER)).toMatchObject({
    points: 300, heldPoints: 200, status: "held", profileRoute: `/admin/customers/${RENTER}`,
  });
  expect(rewards.campaigns[0]).toMatchObject({ name: "Launch bonus", costCents: 500 });
  expect(rewards.summary).toMatchObject({ pointsIssued: 500, abuseHolds: 1 });
});

it("shows pending approvals in the audit module and derives health from real tables", async () => {
  await t.as("superuser");
  await t.db.query(
    `insert into public.approval_requests (kind, entity_type, entity_id, requested_by, reason)
     values ('refund', 'booking', 'bk-13j', '${OTHER}', 'over the staff limit')`,
  );
  await t.db.query(
    `insert into public.stripe_events (id, type, stripe_created_at, outcome)
     values ('evt_13j', 'payment_intent.succeeded', now(), 'failed')`,
  );
  await asStaff(SUPER);
  const audit = await rpc<{ items: Array<{ action: string; entityId: string; result: string }> }>(
    "public.staff_audit('approvals', 100)",
  );
  expect(audit.items.some((item) =>
    item.action === "approval_pending" && item.entityId === "bk-13j" && item.result === "pending")).toBe(true);

  const health = await rpc<{
    items: Array<{ name: string; status: string; detail: string; rpc?: string }>;
  }>("public.staff_health()");
  expect(health.items.map((item) => item.name)).toContain("Webhook backlog");
  expect(health.items.find((item) => item.name === "Webhook backlog")?.status).toBe("warning");
  const configJob = health.items.find((item) => item.name === "Scheduled configuration");
  expect(configJob?.rpc).toBe("staff_run_config_versions");
  expect(JSON.stringify(health.items)).not.toContain("decrypted_secret");
});
