// Local-only staff bootstrap: `pnpm seed:localstaff`.
// Creates the demo Admin and Super Admin auth users and their staff_members rows. Refuses to run
// against anything that is not a local Supabase stack. Production staff must be seeded explicitly.
import { createClient } from "@supabase/supabase-js";

const env = process.env;
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY;
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

if (env.NODE_ENV === "production") fail("Refusing to run with NODE_ENV=production.");
if (!url || !key) fail("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.");

const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  fail(`Refusing to seed staff into ${host}: this script is local-only.`);
}

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const staff = [
  { email: "admin@demo.test", role: "admin", first: "Avery", last: "Admin" },
  { email: "superadmin@demo.test", role: "super_admin", first: "Sam", last: "Super Admin" },
];

async function ensureUser({ email, first, last }) {
  const { data, error } = await db.auth.admin.listUsers({ perPage: 1000 });
  if (error) fail(`list users: ${error.message}`);
  let user = data?.users.find((u) => u.email?.toLowerCase() === email.toLowerCase());
  if (!user) {
    const created = await db.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { given_name: first, family_name: last },
    });
    if (created.error) fail(`create ${email}: ${created.error.message}`);
    user = created.data.user;
  }
  const profile = await db
    .from("profiles")
    .update({ first_name: first, last_name: last, city: "Omaha", postal_code: "68132" })
    .eq("id", user.id);
  if (profile.error) fail(`profile ${email}: ${profile.error.message}`);
  return user;
}

for (const member of staff) {
  const user = await ensureUser(member);
  const { error } = await db.from("staff_members").upsert(
    {
      user_id: user.id,
      role: member.role,
      status: "active",
      refund_limit_cents: null,
      refund_daily_limit_cents: null,
    },
    { onConflict: "user_id" },
  );
  if (error) fail(`staff ${member.email}: ${error.message}`);
  console.log(`✓ ${member.role}: ${member.email}`);
}

console.log("Local staff ready. First sign-in will show the authenticator setup secret.");
