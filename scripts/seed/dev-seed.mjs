// Dev seed: `pnpm db:seed`. Loads ~30 Omaha listings into a LOCAL Supabase stack.
// Refuses to run against anything that is not localhost, or when NODE_ENV=production.
import { createClient } from "@supabase/supabase-js";
import { CATEGORIES, OWNERS, buildListings } from "./data.mjs";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key)
  throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (.env.local).");

const host = new URL(url).hostname;
if (
  process.env.NODE_ENV === "production" ||
  !["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)
) {
  throw new Error(
    `Refusing to seed ${host}: the dev seed only runs against a local Supabase stack.`,
  );
}

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const check = ({ error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
};

async function ensureOwner({ email, first, last }) {
  const { data } = await db.auth.admin.listUsers({ perPage: 200 });
  let user = data?.users.find((u) => u.email === email);
  if (!user) {
    const created = await db.auth.admin.createUser({
      email,
      email_confirm: true,
      user_metadata: { given_name: first, family_name: last },
    });
    check(created, `create ${email}`);
    user = created.data.user;
  }
  check(
    await db.from("profiles").update({ city: "Omaha", postal_code: "68132" }).eq("id", user.id),
    "profile",
  );
  return user.id;
}

const ownerIds = [];
for (const owner of OWNERS) ownerIds.push(await ensureOwner(owner));

// Categories are reference data from migration 20261126170000_categories_reference.sql.
const { data: cats, error: catError } = await db.from("categories").select("id, slug");
check({ error: catError }, "read categories");
const categoryIdBySlug = Object.fromEntries(cats.map((c) => [c.slug, c.id]));
const missing = CATEGORIES.filter((c) => !categoryIdBySlug[c.slug]).map((c) => c.slug);
if (missing.length) {
  throw new Error(`Categories missing (run migrations first): ${missing.join(", ")}`);
}

const rows = buildListings(ownerIds, categoryIdBySlug);
for (const row of rows) {
  const id = row.listing.id;
  check(await db.from("listings").upsert(row.listing), `listing ${id}`);
  check(await db.from("listing_private_address").upsert(row.address), `address ${id}`);
  check(await db.from("listing_pricing").upsert(row.pricing), `pricing ${id}`);
  check(await db.from("listing_discount_tiers").upsert(row.discounts), `discounts ${id}`);
  check(await db.from("listing_handoff").upsert(row.handoff), `handoff ${id}`);
  check(
    await db.from("listing_photos").upsert(row.photos, { onConflict: "listing_id,position" }),
    `photos ${id}`,
  );
}

console.log(
  `Seeded ${OWNERS.length} owners, ${CATEGORIES.length} categories and ${rows.length} listings into ${host}.`,
);
