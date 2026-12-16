// @vitest-environment node
import { LISTING, OWNER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";

/** Phase 13b: versioned config, scheduled apply, revert, RPC validation and DB-side feature gates. */
const SUPER = "00000000-0000-4000-8000-000000000031";
const ADMIN = "00000000-0000-4000-8000-000000000032";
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
    ('${SUPER}', 'config-super@ybuy.test', now()), ('${ADMIN}', 'config-admin@ybuy.test', now())`);
  await t.db.query(`insert into public.staff_members (user_id, role, status) values
    ('${SUPER}', 'super_admin', 'active'), ('${ADMIN}', 'admin', 'active')`);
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
const scalar = <T>(expr: string, params: unknown[] = []) => rpc<T>(expr, params);
const configValue = async <T>(key: string) =>
  Number(
    await scalar<string>(`(select to_jsonb(c) ->> $1::text from public.platform_config c limit 1)`, [key]),
  ) as T;
const versions = <T = Array<Record<string, unknown>>>(key: string) =>
  rpc<T>(`(select public.config_history($1::text))`, [key]);
const auditCount = async (action?: string) => {
  await t.as("superuser");
  return t.one<number>(
    `select count(*)::int as r from public.admin_audit_log ${action ? "where action = $1" : ""}`,
    action ? [action] : [],
  );
};

it("records immediate changes as active versions with the value they replaced", async () => {
  await asStaff(SUPER);
  expect(await rpc("public.config_set('service_fee_bps', '1200'::jsonb, 'raise renter fee', null::timestamptz)")).toMatchObject({
    ok: true,
    status: "active",
  });
  expect(await configValue<number>("service_fee_bps")).toBe(1200);
  const first = await versions("service_fee_bps");
  expect(first).toHaveLength(1);
  expect(first[0]).toMatchObject({ previous: 1000, status: "active" });

  expect(await rpc("public.config_set('service_fee_bps', '1300'::jsonb, 'raise again', null::timestamptz)")).toMatchObject({
    ok: true,
    status: "active",
  });
  const second = await versions("service_fee_bps");
  expect(second).toHaveLength(2);
  expect(second[0]).toMatchObject({ value: 1300, previous: 1200, status: "active" });
  expect(await auditCount("config_changed")).toBe(2);
});

it("validates config updates with the raised 99% discount ceiling", async () => {
  await asStaff(SUPER);
  expect(
    await rpc("public.config_set('max_discount_bps', '9900'::jsonb, 'raise discount ceiling', null::timestamptz)"),
  ).toMatchObject({ ok: true, status: "active" });
  expect(await configValue<number>("max_discount_bps")).toBe(9900);
  expect(
    await rpc("public.config_set('service_fee_bps', '1200'::jsonb, 'raise renter fee', null::timestamptz)"),
  ).toMatchObject({ ok: true, status: "active" });
});

it("applies a due scheduled version once and leaves pending versions alone", async () => {
  await asStaff(SUPER);
  const scheduled = await rpc<{ ok: boolean; versionId: string }>(
    "public.config_set('booking_hold_minutes', '45'::jsonb, 'longer hold', now() + interval '1 minute')",
  );
  expect(scheduled.ok).toBe(true);
  expect(await configValue<number>("booking_hold_minutes")).toBe(35);
  expect((await versions("booking_hold_minutes"))[0]).toMatchObject({ status: "scheduled" });

  await t.as("superuser");
  await t.db.query("update public.config_versions set effective_at = now() - interval '1 minute' where id = $1", [
    scheduled.versionId,
  ]);
  await t.db.query(`insert into public.config_versions (key, value, previous, effective_at, reason, created_by, status)
    values ('booking_hold_minutes', '50'::jsonb, '35'::jsonb, now() - interval '1 minute',
            'later hold', $1, 'scheduled')`, [SUPER]);

  await t.as("service_role");
  expect(await scalar<number>("public.config_apply_due_versions()")).toBe(2);
  await t.as("superuser");
  expect(await configValue<number>("booking_hold_minutes")).toBe(50);
  expect(
    await scalar<number>(
      "(select count(*)::int from public.config_versions where status = 'active' and key = 'booking_hold_minutes')",
    ),
  ).toBe(1);
  expect(await auditCount("config_applied")).toBe(2);
});

it("cancels a scheduled version and reverts an applied one by creating a new version", async () => {
  await asStaff(SUPER);
  const scheduled = await rpc<{ versionId: string }>(
    "public.config_set('max_listing_photos', '5'::jsonb, 'more photos', now() + interval '1 day')",
  );
  expect(await rpc("public.config_cancel_scheduled($1::uuid, 'not needed')", [scheduled.versionId])).toMatchObject({
    ok: true,
    status: "cancelled",
  });
  expect(await configValue<number>("max_listing_photos")).toBe(4);
  expect((await versions("max_listing_photos"))[0]).toMatchObject({ status: "cancelled" });

  const changed = await rpc<{ versionId: string }>(
    "public.config_set('tax_rate_bps', '800'::jsonb, 'raise tax', null::timestamptz)",
  );
  expect(await configValue<number>("tax_rate_bps")).toBe(800);
  expect(await rpc("public.config_revert($1::uuid, 'restore old tax')", [changed.versionId])).toMatchObject({
    ok: true,
    status: "active",
  });
  expect(await configValue<number>("tax_rate_bps")).toBe(700);
  const history = await versions("tax_rate_bps");
  expect(history).toHaveLength(2);
  expect(history[0]).toMatchObject({ value: 700, previous: 800, status: "active" });
  expect(await auditCount("config_reverted")).toBe(1);
});

it("refuses invalid cross-field changes and logs each refusal", async () => {
  await asStaff(SUPER);
  const cases: Array<[string, string]> = [
    ["bid_floor_bps", "14000"], // floor must stay below bid_cap_bps (13000)
    ["new_owner_review_value_cents", "500001"], // must stay below the max item value tier
    ["service_fee_min_cents", "100001"], // min fee above the max fee
    ["default_admin_refund_limit_cents", "600000"], // per-refund above the daily limit ($5,000)
  ];
  for (const [key, value] of cases) {
    expect(
      await rpc(`public.config_set($1::text, $2::jsonb, 'invalid config value', null::timestamptz)`, [
        key,
        JSON.parse(value),
      ]),
    ).toMatchObject({
      ok: false,
      code: "validation_failed",
    });
  }
  expect(await configValue<number>("bid_floor_bps")).toBe(7000);
  expect(await configValue<number>("tax_rate_bps")).toBe(700);
  expect(await auditCount("config_changed")).toBe(4);
});

it("keeps existing flags on by default and the emergency off needs no fresh code", async () => {
  await t.as("authenticated", RENTER);
  for (const key of ["auction_enabled", "delivery_enabled", "insurance_enabled", "ai_listing_draft", "places_autocomplete"]) {
    expect(await scalar<boolean>(`public.flag_enabled($1::text, $2::uuid)`, [key, RENTER])).toBe(true);
  }
  for (const key of ["rewards_enabled", "referral_enabled"]) {
    expect(await scalar<boolean>(`public.flag_enabled($1::text, $2::uuid)`, [key, RENTER])).toBe(false);
  }

  await asStaff(SUPER, { ageMinutes: 60 });
  expect(await rpc("public.flag_emergency_off('auction_enabled', 'auction incident')")).toMatchObject({ ok: true });
  await t.as("authenticated", RENTER);
  expect(await scalar<boolean>("public.flag_enabled('auction_enabled', $1::uuid)", [RENTER])).toBe(false);
  await t.fails("select public.place_bid($1::uuid, 1000)", /feature_disabled/, [LISTING]);
  expect(await auditCount("flag_emergency_off")).toBe(1);
});

it("requires fresh code for normal flag changes and checks flags inside other feature RPCs", async () => {
  await asStaff(SUPER, { ageMinutes: 60 });
  expect(
    await rpc("public.flag_set('delivery_enabled', false, 'all', 100, null, null, 'turn delivery off')"),
  ).toMatchObject({ ok: false, code: "reauth_required" });
  await asStaff(SUPER);
  expect(
    await rpc("public.flag_set('delivery_enabled', false, 'all', 100, null, null, 'turn delivery off')"),
  ).toMatchObject({ ok: true });

  await t.as("authenticated", RENTER);
  expect(await scalar<boolean>("public.flag_enabled('delivery_enabled', $1::uuid)", [RENTER])).toBe(false);
  await t.as("service_role");
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ role: "service_role", sub: RENTER }),
  ]);
  await t.fails(
    `select public.create_booking($1::uuid, $2::uuid, current_date + 2, current_date + 3,
       1, 'delivery', '{}'::jsonb, '{}'::jsonb, false, false, null::public.delivery_type,
       null, null, null, null::uuid, null::uuid, null::timestamptz, null::timestamptz,
       '{"dailyRateCents":500,"discountTiers":[]}'::jsonb)`,
    /feature_disabled/,
    [RENTER, LISTING],
  );

  await asStaff(SUPER);
  for (const key of ["ai_listing_draft", "places_autocomplete", "insurance_enabled"]) {
    expect(await rpc(`public.flag_emergency_off($1::text, 'incident review')`, [key])).toMatchObject({ ok: true });
  }
  await t.as("authenticated", OWNER);
  await t.fails("select public.ai_draft_reserve($1::uuid, 1)", /feature_disabled/, [LISTING]);
  expect(await scalar<boolean>("public.protection_available(20000)")).toBe(false);
  expect(await rpc("public.rewards_access()")).toMatchObject({ ok: false, code: "feature_disabled" });
  expect(await rpc("public.referral_access()")).toMatchObject({ ok: false, code: "feature_disabled" });
  await t.as("service_role");
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ role: "service_role", sub: OWNER }),
  ]);
  expect(await scalar<boolean>("public.places_rate_hit('test-key')")).toBe(false);

  await asStaff(SUPER);
  expect(
    await rpc("public.flag_set('auction_enabled', true, 'all', 100, null, null, 'restore auction')"),
  ).toMatchObject({ ok: true });
  await t.as("authenticated", RENTER);
  expect(await scalar<boolean>("public.flag_enabled('auction_enabled', $1::uuid)", [RENTER])).toBe(true);
});
