// @vitest-environment node
import { OTHER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { PGlite } from "@electric-sql/pglite";

type CallbackState = {
  phoneMasked: string | null;
  current: { id: string; phoneMasked: string; start: string } | null;
  windows: { start: string; end: string; full: boolean }[];
};

let snapshot: File | Blob;
let t: Db;
let originalConfig: Record<string, unknown>;
const STAFF = "00000000-0000-4000-8000-000000000041";

beforeAll(async () => {
  const before = new PGlite({ loadDataDir: await buildSnapshot({ before: "20270106120900_support_schedule_config.sql" }) });
  originalConfig = (await before.query<{ r: Record<string, unknown> }>("select public.get_app_config() as r")).rows[0]!.r;
  await before.close();
  snapshot = await buildSnapshot();
}, 180_000);

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.as("superuser");
  await t.db.query(`update auth.users set phone = '14025554821', phone_confirmed_at = now() where id = $1`, [RENTER]);
  await t.db.query(`update auth.users set phone = '14025551234', phone_confirmed_at = now() where id = $1`, [OTHER]);
  await t.db.query(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'staff@example.com', now())`, [STAFF]);
  await t.db.query("insert into public.staff_members (user_id, role, status) values ($1, 'admin', 'active')", [STAFF]);
  await t.db.exec(`update public.platform_config set callback_enabled = true, callback_slots_per_window = 1,
    support_holidays = '{}', support_hours = (
      select jsonb_object_agg(day, jsonb_build_object('open', '00:00', 'close', '24:00'))
      from unnest(array['monday','tuesday','wednesday','thursday','friday','saturday','sunday']) day
    )`);
});

afterEach(async () => {
  await t.db.close();
});

async function state() {
  return t.one<CallbackState>("select public.my_callback_state() as r");
}

it("masks the saved number and keeps callback phone data private", async () => {
  await t.as("authenticated", RENTER);
  const result = await state();
  expect(result.phoneMasked).toBe("(•••) •••-4821");
  expect(JSON.stringify(result)).not.toContain("4025554821");
  expect(result.windows.length).toBeGreaterThan(0);
  await t.fails("select * from public.support_callbacks", /permission denied/);
  await t.as("anon");
  await t.fails("select public.my_callback_state()", /permission denied/);
});

it("uses the verified phone and enforces one open callback and window capacity", async () => {
  await t.as("authenticated", RENTER);
  const first = (await state()).windows[0]!;
  await t.fails("update public.profiles set phone = '4021234567' where id = $1", /permission denied/, [RENTER]);
  const created = await t.one<{ id: string; phoneMasked: string }>(
    "select public.request_callback($1, 'Booking') as r", [first.start]);
  expect(created.phoneMasked).toBe("(•••) •••-4821");
  await t.fails("select public.request_callback($1, 'Booking')", /rate_limited/, [first.start]);
  await t.as("authenticated", OTHER);
  expect((await state()).windows[0]?.full).toBe(true);
  await t.fails("select public.request_callback($1, 'Booking')", /rate_limited/, [first.start]);
  await t.as("authenticated", RENTER);
  await t.one("select public.cancel_callback($1) as r", [created.id]);
  await t.as("authenticated", OTHER);
  expect((await state()).windows[0]?.full).toBe(false);
});

it("reschedules an existing callback without exposing its number", async () => {
  await t.as("authenticated", RENTER);
  const windows = (await state()).windows;
  const created = await t.one<{ id: string }>(
    "select public.request_callback($1, 'Payments') as r", [windows[0]!.start]);
  await t.one("select public.request_callback($1, 'Payments', null, null, $2) as r",
    [windows[1]!.start, created.id]);
  const current = (await state()).current;
  expect(current?.start).toBe(windows[1]!.start);
  expect(JSON.stringify(current)).not.toContain("4025554821");
});

it("rejects supplied callback numbers and requires an auth-confirmed number", async () => {
  await t.as("authenticated", RENTER);
  const first = (await state()).windows[0]!;
  await t.fails("select public.request_callback(p_start => $1, p_topic => 'Booking', p_phone => '+14025559876')",
    /function .* does not exist/, [first.start]);
  await t.as("superuser");
  await t.db.query("update auth.users set phone_confirmed_at = null where id = $1", [RENTER]);
  await t.as("authenticated", RENTER);
  await t.fails("select public.request_callback($1, 'Booking')", /invalid_request/, [first.start]);
});

it("updates the pending number only after verification and clears it on deletion", async () => {
  await t.as("authenticated", RENTER);
  const first = (await state()).windows[0]!;
  const created = await t.one<{ id: string }>("select public.request_callback($1, 'Booking') as r", [first.start]);
  await t.as("superuser");
  await t.db.query("update auth.users set phone = '14025554321', phone_confirmed_at = now() where id = $1", [RENTER]);
  await t.as("authenticated", RENTER);
  expect((await state()).current?.phoneMasked).toBe("(•••) •••-4321");
  await t.as("superuser");
  await t.db.query("update public.profiles set deleted_at = now() where id = $1", [RENTER]);
  expect(await t.one("select phone as r from public.support_callbacks where ticket_id = $1", [created.id])).toBeNull();
  expect(await t.one("select status as r from public.support_requests where id = $1", [created.id])).toBe("closed");
});

it("preserves existing public configuration fields and leaves callbacks disabled by default", async () => {
  await t.as("superuser");
  await t.db.exec("update public.platform_config set callback_enabled = false");
  const config = await t.one<Record<string, unknown>>("select public.get_app_config() as r");
  function preservesKeys(before: Record<string, unknown>, after: Record<string, unknown>) {
    for (const [key, value] of Object.entries(before)) {
      expect(after).toHaveProperty(key);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        expect(after[key]).toBeTruthy();
        preservesKeys(value as Record<string, unknown>, after[key] as Record<string, unknown>);
      }
    }
  }
  preservesKeys(originalConfig, config);
  expect(Object.keys(config)).toEqual(expect.arrayContaining([
    "environment", "auth", "legal", "features", "featureFlags", "security", "avatar", "listing", "places", "support",
  ]));
  expect(config.support).toMatchObject({ phone: null, timezone: "America/Chicago", callbackEnabled: false, slotsPerWindow: 1 });
  expect(config.listing).toHaveProperty("pricing.maxRentalDays");
  await t.as("authenticated", RENTER);
  expect((await state()).windows).toEqual([]);
});

it("accepts E.164 support numbers while rejecting malformed values", async () => {
  await t.as("superuser");
  await t.db.exec("update public.platform_config set support_phone = '+442079460123'");
  await t.db.exec(`insert into public.config_validation
    select (jsonb_populate_record(null::public.config_validation, to_jsonb(c))).* from public.platform_config c`);
  await t.fails("update public.platform_config set support_phone = '02079460123'", /check constraint/);
  await t.fails("update public.config_validation set support_phone = '+0123'", /check constraint/);
});

it("audits the staff phone reveal and queues an email when there is no answer", async () => {
  await t.as("authenticated", RENTER);
  const first = (await state()).windows[0]!;
  const created = await t.one<{ id: string }>("select public.request_callback($1, 'Booking') as r", [first.start]);
  await t.as("authenticated", STAFF);
  const now = Math.floor(Date.now() / 1000);
  await t.db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({
    role: "authenticated", sub: STAFF, aal: "aal2",
    amr: [{ method: "password", timestamp: now }, { method: "totp", timestamp: now }],
  })]);
  const queue = await t.one<{ items: { id: string }[] }>("select public.staff_callback_queue() as r");
  expect(queue.items[0]?.id).toBe(created.id);
  expect(JSON.stringify(queue)).not.toContain("4025554821");
  const revealed = await t.one<{ phone: string }>(
    "select public.staff_callback_reveal($1, 'Calling customer', 'callback') as r", [created.id]);
  expect(revealed.phone).toBe("+14025554821");
  expect(await t.one("select public.staff_callback_action($1, 'no_answer') as r", [created.id])).toMatchObject({ ok: true });
  await t.as("superuser");
  expect(await t.one<number>("select count(*)::int as r from public.admin_audit_log where action = 'callback_reveal' and entity_id = $1", [created.id])).toBe(1);
  expect(await t.one<number>(`select count(*)::int as r from public.notification_emails e
    join public.notifications n on n.id = e.notification_id
    where n.user_id = $1 and n.type = 'callback_no_answer'`, [RENTER])).toBe(1);
});
