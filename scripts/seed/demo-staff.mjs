// Demo staff accounts for the three staff apps (docs/staff-apps-scenarios.md F9):
//   pnpm seed:demostaff -- --agent you+agent@example.com --supervisor you+sup@example.com --admin you+admin@example.com
//   pnpm seed:demostaff -- --owner you@gmail.com   (one account, switches between all three roles)
//
// - Runs only against a local Supabase stack or the ReYbuy dev project. It refuses the production project.
// - Staff sign in with an email code, so each address must be an inbox you can read (plus-addresses work).
// - The first sign-in sets up the authenticator app. No password or secret is printed or stored here.
// - Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env.local; never paste the key anywhere.
import { createClient } from "@supabase/supabase-js";

const DEV_REF = "pchowdsutookdorsprec";
const PROD_REF = "xwmnfnhnnxxaarbfkqrp";
const env = process.env;
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, all) => (cur.startsWith("--") ? [...acc, [cur.slice(2), all[i + 1]]] : acc), []),
);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
if (env.NODE_ENV === "production") fail("Refusing to run with NODE_ENV=production.");
if (!url || !key) fail("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.");
const host = new URL(url).hostname;
const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
if (host.startsWith(`${PROD_REF}.`)) fail("Refusing to seed the production project.");
if (!local && !host.startsWith(`${DEV_REF}.`)) fail(`Refusing to seed ${host}: only local or the ReYbuy dev project (${DEV_REF}).`);

const emailOk = (e) => typeof e === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
const people = [
  { arg: "agent", role: "agent", first: "Priya", last: "Shah (demo)", title: "Support agent", team: "support",
    queues: ["general", "callbacks", "disputes"], capacity: 12, shift: "Mon–Fri 8–4",
    skills: { "General questions": 3, "Phone call backs": 2, Disputes: 2, Spanish: 3 } },
  { arg: "supervisor", role: "admin", first: "Ana", last: "Torres (demo)", title: "Support supervisor", team: "support",
    queues: ["triage", "disputes", "escalations"], capacity: 8, shift: "Mon–Fri 8–5", canApprove: true,
    skills: { Triage: 3, Disputes: 3, Escalations: 2, "General questions": 3, "Payments & refunds": 2 } },
  { arg: "admin", role: "super_admin", first: "Sam", last: "Admin (demo)", title: "Head of operations", team: "leadership",
    queues: ["escalations", "safety"], capacity: 20, shift: "On call nights and weekends", canApprove: true,
    skills: { Escalations: 3, "Trust & safety": 2, "Payments & refunds": 2 } },
];
// --owner <email>: one existing account (e.g. your Gmail, so Google sign-in works) becomes the Admin
// and may switch itself to Support agent or Support supervisor for testing. Its profile is not changed.
if (args.owner) {
  if (!emailOk(args.owner)) fail("Pass --owner <your email>.");
  const db0 = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: all, error: e0 } = await db0.auth.admin.listUsers({ perPage: 1000 });
  if (e0) fail(`list users: ${e0.message}`);
  let owner = all.users.find((u) => u.email?.toLowerCase() === args.owner.toLowerCase());
  if (!owner) {
    const created = await db0.auth.admin.createUser({ email: args.owner, email_confirm: true });
    if (created.error) fail(`create ${args.owner}: ${created.error.message}`);
    owner = created.data.user;
  }
  const { error } = await db0.from("staff_members").upsert({
    user_id: owner.id, role: "super_admin", status: "active", title: "Admin", team: "leadership", queues: [],
    capacity: 20, can_approve: true, available: true, refund_limit_cents: null,
    switch_roles: ["agent", "admin", "super_admin"],
  }, { onConflict: "user_id" });
  if (error) fail(`owner ${args.owner}: ${error.message}`);
  console.log(`✓ ${args.owner} is the Admin and can switch to Support agent or Support supervisor.`);
  console.log("  Sign in at /admin/sign-in, /supervisor/sign-in or /support/sign-in (Google or email code);");
  console.log("  signing in at an app switches the account to that app's role.");
  if (!args.agent && !args.supervisor && !args.admin) process.exit(0);
}

for (const p of people) {
  p.email = args[p.arg] ?? (local ? `${p.arg === "admin" ? "superadmin" : p.arg}@demo.test` : undefined);
  if (!emailOk(p.email)) fail(`Pass --${p.arg} <email you can read> (staff sign in with an email code).`);
}

if (new Set(people.map((p) => p.email.toLowerCase())).size !== people.length) {
  fail("Use three different emails (one person can hold only one staff role). Plus-addresses work: you+agent@…, you+sup@…, you+admin@….");
}

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const { data: list, error: listError } = await db.auth.admin.listUsers({ perPage: 1000 });
if (listError) fail(`list users: ${listError.message}`);

const ids = {};
for (const p of people) {
  let user = list.users.find((u) => u.email?.toLowerCase() === p.email.toLowerCase());
  if (!user) {
    const created = await db.auth.admin.createUser({
      email: p.email,
      email_confirm: true,
      user_metadata: { given_name: p.first, family_name: p.last },
    });
    if (created.error) fail(`create ${p.email}: ${created.error.message}`);
    user = created.data.user;
  }
  ids[p.arg] = user.id;
  const profile = await db.from("profiles").update({ first_name: p.first, last_name: p.last, city: "Omaha", postal_code: "68132" }).eq("id", user.id);
  if (profile.error) fail(`profile ${p.email}: ${profile.error.message}`);
}

for (const p of people) {
  const { error } = await db.from("staff_members").upsert(
    {
      user_id: ids[p.arg],
      role: p.role,
      status: "active",
      title: p.title,
      team: p.team,
      queues: p.queues,
      skills: p.skills,
      capacity: p.capacity,
      shift: p.shift,
      can_approve: Boolean(p.canApprove),
      available: true,
    },
    { onConflict: "user_id" },
  );
  if (error) fail(`staff ${p.email}: ${error.message}`);
}

// Managers last: each manager must already be staff (agent → supervisor → Admin).
for (const [who, manager] of [["supervisor", "admin"], ["agent", "supervisor"]]) {
  const { error } = await db.from("staff_members").update({ manager_id: ids[manager] }).eq("user_id", ids[who]);
  if (error) fail(`manager for ${who}: ${error.message}`);
}
for (const p of people) console.log(`✓ ${p.title}: ${p.email} → /${p.arg === "agent" ? "support" : p.arg}/sign-in`);

console.log("\nDemo staff ready. Each signs in at their own app with an email code, then sets up the authenticator app.");
console.log("Each account can open only its own app: agent → /support, supervisor → /supervisor, admin → /admin.");
