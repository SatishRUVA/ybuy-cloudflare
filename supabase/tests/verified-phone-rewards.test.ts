// @vitest-environment node
import { buildSnapshot, openDb, RENTER, OTHER, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;
beforeAll(async () => { snapshot = await buildSnapshot(); }, 180_000);
beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.exec("update public.feature_flags set enabled = true where key = 'rewards_enabled'");
});
afterEach(async () => { await t.db.close(); });

async function confirm(user = RENTER, phone = "14025554821") {
  await t.as("superuser");
  await t.db.query("update auth.users set phone = $1, phone_change = '', phone_confirmed_at = now() where id = $2", [phone, user]);
}
async function ledgerCount(user = RENTER) {
  return t.one<number>("select count(*)::int as r from public.reward_ledger where user_id = $1 and reason = 'signup_verified'", [user]);
}
async function receipt(user = RENTER) {
  await t.as("authenticated", user);
  try { return await t.one("select public.my_signup_reward_status() as r"); }
  finally { await t.as("superuser"); }
}

it("awards test phones ordinarily once, with private ledger proof and lifetime claims", async () => {
  await t.fails("update auth.users set phone_change = '15555550100' where id = $1", /valid US/, [RENTER]);
  await t.db.exec("insert into vault.decrypted_secrets values ('sms_test_otp_project_ref', 'xwmnfnhnnxxaarbfkqrp')");
  await t.fails("update auth.users set phone_change = '15555550100' where id = $1", /valid US/, [RENTER]);
  await t.db.exec("update vault.decrypted_secrets set decrypted_secret = 'pchowdsutookdorsprec' where name = 'sms_test_otp_project_ref'");
  await t.db.exec("update public.platform_config set reward_signup_points = 725, value_of_100_points_cents = 200");
  expect(await receipt()).toMatchObject({ status: "unverified", grant: null, balancePoints: 0 });
  for (const phone of ["15555550100", "15555550101", "15555550102"]) {
    await confirm(RENTER, phone);
    expect(await t.one("select phone as r from public.profiles where id = $1", [RENTER])).toBe(`+${phone}`);
    await t.db.query("select public.grant_verified_signup($1)", [RENTER]);
    expect(await ledgerCount()).toBe(1);
  }
  expect(await t.one("select count(*)::int as r from public.reward_phone_claims")).toBe(1);
  await t.fails("update auth.users set phone_change = '+15555550102' where id = $1", /This number is already on another account/, [OTHER]);
  await t.fails("update auth.users set phone_change = '15555550200' where id = $1", /valid US/, [OTHER]);
  await confirm(RENTER, "15555550100");
  const ledgerId = await t.one("select id as r from public.reward_ledger where user_id = $1 and reason = 'signup_verified'", [RENTER]);
  expect(await receipt()).toEqual({ userId: RENTER, status: "granted", balancePoints: 725,
    grant: { id: ledgerId, points: 725, creditCents: 1450 } });
  expect(await receipt(OTHER)).toEqual({ userId: OTHER, status: "unverified", balancePoints: 0, grant: null });
  await t.db.exec("update public.feature_flags set enabled = false where key = 'rewards_enabled'");
  await t.db.exec("update public.feature_flags set enabled = true where key = 'rewards_enabled'");
  expect(await ledgerCount()).toBe(1);
  await t.db.query("delete from auth.users where id = $1", [RENTER]);
  await confirm(OTHER, "15555550100");
  expect(await ledgerCount(OTHER)).toBe(0);
  expect(await receipt(OTHER)).toEqual({ userId: OTHER, status: "already_claimed", balancePoints: 0, grant: null });
  expect(await t.one("select count(*)::int as r from public.reward_phone_claims")).toBe(1);
});

it("reserves a disabled test-phone reward and exposes a grant only after flag enablement", async () => {
  await t.db.exec("insert into vault.decrypted_secrets values ('sms_test_otp_project_ref', 'pchowdsutookdorsprec')");
  await t.db.exec("update public.feature_flags set enabled = false where key = 'rewards_enabled'");
  await confirm(RENTER, "15555550103");
  expect(await receipt()).toEqual({ userId: RENTER, status: "rewards_off", balancePoints: 0, grant: null });
  expect(await t.one("select granted_at as r from public.reward_phone_claims")).toBeNull();
  await t.db.exec("update public.feature_flags set enabled = true where key = 'rewards_enabled'");
  expect(await receipt()).toMatchObject({ status: "granted", balancePoints: 500, grant: { points: 500, creditCents: 500 } });
  await t.db.exec("update public.feature_flags set enabled = true where key = 'rewards_enabled'");
  expect(await ledgerCount()).toBe(1);
  await t.as("anon");
  await t.fails("select public.my_signup_reward_status()", /permission denied/);
});

it("awards configured rental-credit points once, atomically, only after both confirmations", async () => {
  await t.db.exec("update public.platform_config set reward_signup_points = 725, value_of_100_points_cents = 200");
  await t.db.query("update auth.users set email_confirmed_at = null where id = $1", [RENTER]);
  await confirm();
  expect(await ledgerCount()).toBe(0);
  await t.db.query("update auth.users set email_confirmed_at = now() where id = $1", [RENTER]);
  await confirm();
  expect(await ledgerCount()).toBe(1);
  expect(await t.one("select points as r from public.reward_balances where user_id = $1", [RENTER])).toBe(725);
  expect(await t.one("select cost_cents as r from public.reward_ledger where user_id = $1", [RENTER])).toBe(1450);
  expect(await t.one("select phone as r from public.profiles where id = $1", [RENTER])).toBe("+14025554821");
  await t.as("authenticated", RENTER);
  await t.fails("select * from public.reward_phone_claims", /permission denied/);
  await t.fails("select public.grant_verified_signup($1)", /permission denied/, [RENTER]);
  await t.fails("update public.profiles set phone = '+14025551234' where id = $1", /permission denied/, [RENTER]);
});

it("refuses another active account at request and confirmation, across phone storage formats", async () => {
  await confirm();
  await t.fails("update auth.users set phone_change = '+14025554821' where id = $1", /This number is already on another account/, [OTHER]);
  await t.fails("update auth.users set phone = '+14025554821', phone_confirmed_at = now() where id = $1", /This number is already on another account/, [OTHER]);
});

it("keeps a public-schema uniqueness backstop even if the Auth request guard is bypassed", async () => {
  await confirm();
  await t.db.exec("alter table auth.users disable trigger auth_guard_verified_phone");
  await t.fails("update auth.users set phone = '+14025554821', phone_confirmed_at = now() where id = $1",
    /profiles_one_verified_phone/, [OTHER]);
  expect(await t.one("select phone_confirmed_at as r from auth.users where id = $1", [OTHER])).toBeNull();
});

it("keeps HMAC claims across deletion and refuses a second bonus after re-registration", async () => {
  await confirm();
  const hash = await t.one("select encode(phone_hash, 'hex') as r from public.reward_phone_claims");
  await t.db.query("delete from auth.users where id = $1", [RENTER]);
  expect(await t.one("select encode(phone_hash, 'hex') as r from public.reward_phone_claims")).toBe(hash);
  await confirm(OTHER);
  expect(await ledgerCount(OTHER)).toBe(0);
  expect(await t.one("select count(*)::int as r from public.reward_phone_claims")).toBe(1);
  expect(await receipt(OTHER)).toMatchObject({ status: "already_claimed", grant: null });
});

it("records disabled eligibility and grants when enabled, never twice", async () => {
  await t.db.exec("update public.feature_flags set enabled = false where key = 'rewards_enabled'");
  await confirm();
  expect(await ledgerCount()).toBe(0);
  expect(await t.one("select granted_at as r from public.reward_phone_claims")).toBeNull();
  await t.db.exec("update public.feature_flags set enabled = true where key = 'rewards_enabled'");
  expect(await ledgerCount()).toBe(1);
  await t.db.exec("update public.feature_flags set enabled = true where key = 'rewards_enabled'");
  expect(await ledgerCount()).toBe(1);
});

it("does not grant a reserved phone's bonus after the user switches to a different phone", async () => {
  await t.db.exec("update public.feature_flags set enabled = false where key = 'rewards_enabled'");
  await confirm();
  await confirm(RENTER, "14025551234");
  await confirm(OTHER);
  await t.db.exec("update public.feature_flags set enabled = true where key = 'rewards_enabled'");
  expect(await ledgerCount()).toBe(0);
  expect(await ledgerCount(OTHER)).toBe(0);
  await t.db.query("update auth.users set phone = null, phone_confirmed_at = null where id = $1", [OTHER]);
  await confirm();
  expect(await ledgerCount()).toBe(1);
});

it("rolls back confirmation, claims and credit if the HMAC secret is missing", async () => {
  await t.db.exec("delete from vault.decrypted_secrets where name = 'reward_phone_hmac_key'");
  await t.fails("update auth.users set phone = '14025554821', phone_confirmed_at = now() where id = $1", /missing or too short/, [RENTER]);
  expect(await ledgerCount()).toBe(0);
  expect(await t.one("select phone_confirmed_at as r from auth.users where id = $1", [RENTER])).toBeNull();
});

it("releases a soft-deleted account's phone without releasing its lifetime reward claim", async () => {
  await confirm();
  await t.db.query("update public.profiles set deleted_at = now() where id = $1", [RENTER]);
  await confirm(OTHER);
  expect(await ledgerCount(OTHER)).toBe(0);
  expect(await receipt(OTHER)).toMatchObject({ status: "already_claimed", grant: null });
});

it("handles accounts created with an already-confirmed email and phone", async () => {
  const user = "00000000-0000-4000-8000-000000000099";
  await t.db.query("insert into auth.users(id, email, email_confirmed_at, phone, phone_confirmed_at) values($1, 'new@example.com', now(), '14025554321', now())", [user]);
  expect(await ledgerCount(user)).toBe(1);
});

it.each(["14165554821", "11115554821", "14022114821", "14021234821"])("rejects non-US or invalid NANP numbers in the database: %s", async (phone) => {
  await t.fails("update auth.users set phone_change = $1 where id = $2", /valid US/, [phone, RENTER]);
});
