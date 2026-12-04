// Bootstrap the first Super Admin: `pnpm seed:superadmin` (idempotent). The account must already
// exist in Supabase Auth with a confirmed email. The service-role key is used only in this script;
// the RPC refuses the first Super Admin once one is active. Never prints keys.
//   node --env-file=.env.local scripts/seed/super-admin.mjs
import { createClient } from "@supabase/supabase-js";

const env = process.env;
const email = env.SUPER_ADMIN_EMAIL?.trim();
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};
if (!url || !serviceKey) fail("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local.");
if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail("Set SUPER_ADMIN_EMAIL to the confirmed admin email.");

const db = createClient(url, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const { data, error } = await db.rpc("seed_super_admin", { p_email: email });
if (error) fail(`seed_super_admin: ${error.message}`);
const result = Array.isArray(data) ? data[0] : data;
if (!result?.ok) fail(`Super Admin not seeded: ${result?.code ?? "unknown"}`);
console.log(`✓ Super Admin ready: ${email}`);
