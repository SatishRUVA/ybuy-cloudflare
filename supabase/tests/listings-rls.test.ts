// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Row-level security tests for the Phase 3a discovery tables (config, categories, listings and
 * their child tables, the private pickup address, saved_listings), run on PGlite.
 */
const root = join(__dirname, "..");
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const CAT = "10000000-0000-4000-8000-000000000001";
const INACTIVE_CAT = "10000000-0000-4000-8000-000000000002";
// Listings created as the superuser: A's published, A's draft, B's published.
const A_PUB = "20000000-0000-4000-8000-00000000000a";
const A_DRAFT = "20000000-0000-4000-8000-0000000000ad";
const B_PUB = "20000000-0000-4000-8000-00000000000b";

let db: PGlite;
let snapshot: File | Blob;

beforeAll(async () => {
  const seed = new PGlite();
  await seed.exec(readFileSync(join(__dirname, "supabase-shim.sql"), "utf8"));
  for (const file of readdirSync(join(root, "migrations"))
    .filter((f) => !f.includes("_extension_")) // PostGIS: replaced by the shim
    .sort()) {
    await seed.exec(readFileSync(join(root, "migrations", file), "utf8"));
  }
  snapshot = await seed.dumpDataDir("none");
  await seed.close();
});

type Role = "anon" | "authenticated" | "service_role";
async function as(role: Role, userId?: string) {
  const claims = userId ? JSON.stringify({ sub: userId, role }) : JSON.stringify({ role });
  await db.exec(
    `reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`,
  );
}
async function asSuperuser() {
  await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
}
const ids = async (sql: string, params: unknown[] = []) =>
  (await db.query<{ id: string }>(sql, params)).rows.map((r) => r.id).sort();

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await asSuperuser();
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${A}', 'a@example.com', now()), ('${B}', 'b@example.com', now());
    update public.categories set id = '${CAT}' where slug = 'tools';
    insert into public.categories (id, slug, name, is_active) values ('${INACTIVE_CAT}', 'old', 'Old', false);
    insert into public.listings (id, owner_id, category_id, title, status, approx_area) values
      ('${A_PUB}', '${A}', '${CAT}', 'A published drill', 'published', 'Dundee'),
      ('${A_DRAFT}', '${A}', '${CAT}', 'A draft saw', 'draft', 'Dundee'),
      ('${B_PUB}', '${B}', '${CAT}', 'B published ladder', 'published', 'Benson');
    insert into public.listing_private_address (listing_id, street_address, city, region, postal_code, lat, lng)
      values ('${A_PUB}', '123 Secret St', 'Omaha', 'NE', '68132', 41.256789, -95.934567),
             ('${A_DRAFT}', '9 Hidden Ave', 'Omaha', 'NE', '68132', 41.2, -95.9);
    insert into public.listing_pricing (listing_id, daily_rate_cents) values
      ('${A_PUB}', 2500), ('${A_DRAFT}', 1500);
    insert into public.listing_discount_tiers values ('${A_PUB}', 3, 1000), ('${A_DRAFT}', 3, 1000);
    insert into public.listing_availability (listing_id, starts_on, ends_on) values
      ('${A_PUB}', '2027-01-01', '2027-01-03'), ('${A_DRAFT}', '2027-01-01', '2027-01-03');
    insert into public.listing_handoff (listing_id, pickup_area) values
      ('${A_PUB}', 'Near Memorial Park'), ('${A_DRAFT}', 'Near Elmwood Park');
    insert into public.listing_photos (listing_id, storage_path) values
      ('${A_PUB}', 'a/1.webp'), ('${A_DRAFT}', 'a/2.webp');
  `);
});

afterEach(async () => {
  await db.close();
});

describe("platform_config and listing_value_tiers", () => {
  it.each(["platform_config", "listing_value_tiers"])(
    "%s is public-read, never client-writable",
    async (t) => {
      await as("anon");
      expect((await db.query(`select * from public.${t}`)).rows.length).toBeGreaterThan(0);
      await as("authenticated", A);
      await expect(db.query(`delete from public.${t}`)).rejects.toThrow(/permission denied/);
      await as("anon");
      await expect(db.query(`delete from public.${t}`)).rejects.toThrow(/permission denied/);
    },
  );

  it("cannot be updated by a signed-in user", async () => {
    await as("authenticated", A);
    await expect(db.query("update public.platform_config set service_fee_bps = 0")).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("categories", () => {
  it("shows only active categories to the public and blocks writes", async () => {
    await as("anon");
    const visible = await ids("select id from public.categories");
    expect(visible).toContain(CAT);
    expect(visible).not.toContain(INACTIVE_CAT);
    expect(visible).toHaveLength(8); // reference data from 20261126170000_categories_reference.sql
    await as("authenticated", A);
    await expect(
      db.query("insert into public.categories (slug, name) values ('x', 'X')"),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("listings", () => {
  it("lets the public read published listings only", async () => {
    await as("anon");
    expect(await ids("select id from public.listings")).toEqual([A_PUB, B_PUB].sort());
  });

  it("lets owners see their own drafts, but not other people's", async () => {
    await as("authenticated", A);
    expect(await ids("select id from public.listings")).toEqual([A_PUB, A_DRAFT, B_PUB].sort());
    await as("authenticated", B);
    expect(await ids("select id from public.listings")).toEqual([A_PUB, B_PUB].sort());
  });

  it("lets owners edit only their own listings", async () => {
    await as("authenticated", A);
    const own = await db.query("update public.listings set title = 'New title' where id = $1", [
      A_DRAFT,
    ]);
    const other = await db.query("update public.listings set title = 'Hijack' where id = $1", [
      B_PUB,
    ]);
    expect(own.affectedRows).toBe(1);
    expect(other.affectedRows).toBe(0);
  });

  it("rejects creating a listing for someone else and anonymous writes", async () => {
    await as("authenticated", A);
    await expect(
      db.query("insert into public.listings (owner_id, title) values ($1, 'Fake')", [B]),
    ).rejects.toThrow(/row-level security/);
    await as("anon");
    await expect(
      db.query("insert into public.listings (owner_id, title) values ($1, 'Anon')", [A]),
    ).rejects.toThrow(/permission denied/);
  });

  it("blocks changing the owner and writing server-managed columns", async () => {
    await as("authenticated", A);
    await expect(
      db.query("update public.listings set owner_id = $1 where id = $2", [B, A_DRAFT]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      db.query("update public.listings set approx_lat = 1 where id = $1", [A_DRAFT]),
    ).rejects.toThrow(/permission denied/);
  });

  it("deletes only drafts or archived listings of the owner", async () => {
    await as("authenticated", A);
    expect(
      (await db.query("delete from public.listings where id = $1", [A_PUB])).affectedRows,
    ).toBe(0);
    expect(
      (await db.query("delete from public.listings where id = $1", [B_PUB])).affectedRows,
    ).toBe(0);
    expect(
      (await db.query("delete from public.listings where id = $1", [A_DRAFT])).affectedRows,
    ).toBe(1);
  });
});

describe("publishing rules (listing_publish; owners can't set status directly)", () => {
  async function ready(value: number) {
    await asSuperuser();
    await db.query("update public.listings set item_value_cents = $1, status = 'draft' where id = $2", [
      value,
      A_DRAFT,
    ]);
    await db.query(
      `insert into public.owner_payout_accounts (owner_id, stripe_account_id, details_submitted, payouts_enabled)
       values ($1, 'acct_a', true, true) on conflict do nothing`,
      [A],
    );
    await as("authenticated", A);
  }
  const publish = async () =>
    (await db.query<{ r: { status: string } }>("select public.listing_publish($1) as r", [A_DRAFT]))
      .rows[0]!.r.status;

  it("publishes a complete listing under the instant-publish value", async () => {
    await ready(50_000);
    expect(await publish()).toBe("published");
  });

  it("sends mid-value items to review and refuses items above the limit", async () => {
    await ready(300_000);
    expect(await publish()).toBe("pending_review");
    await ready(600_000);
    await expect(publish()).rejects.toThrow(/value_too_high/);
  });

  it("will not let a client change a listing's status itself", async () => {
    await as("authenticated", A);
    for (const status of ["pending_review", "published"]) {
      await expect(
        db.query(`update public.listings set status = '${status}' where id = $1`, [A_DRAFT]),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it("requires photos, pricing and handoff before publishing", async () => {
    await ready(50_000);
    await db.query("delete from public.listing_photos where listing_id = $1", [A_DRAFT]);
    await expect(publish()).rejects.toThrow(/incomplete/);
    await db.query("delete from public.listing_handoff where listing_id = $1", [A_DRAFT]);
    await expect(publish()).rejects.toThrow(/incomplete/);
  });
});

describe("listing_private_address", () => {
  it("is invisible to the public and to other users", async () => {
    await as("anon");
    await expect(db.query("select * from public.listing_private_address")).rejects.toThrow(
      /permission denied/,
    );
    await as("authenticated", B);
    expect((await db.query("select * from public.listing_private_address")).rows).toEqual([]);
  });

  it("is readable and editable by the listing's owner only", async () => {
    await as("authenticated", A);
    const rows = await db.query<{ street_address: string }>(
      "select street_address from public.listing_private_address",
    );
    expect(rows.rows.map((r) => r.street_address).sort()).toEqual([
      "123 Secret St",
      "9 Hidden Ave",
    ]);
    const own = await db.query(
      "update public.listing_private_address set unit = '2' where listing_id = $1",
      [A_PUB],
    );
    expect(own.affectedRows).toBe(1);
    await as("authenticated", B);
    const other = await db.query(
      "update public.listing_private_address set unit = 'x' where listing_id = $1",
      [A_PUB],
    );
    expect(other.affectedRows).toBe(0);
    await expect(
      db.query(
        "insert into public.listing_private_address (listing_id, street_address, city, region, postal_code) values ($1, '1 Spy Rd', 'Omaha', 'NE', '68132')",
        [A_PUB],
      ),
    ).rejects.toThrow(/row-level security|duplicate key/);
  });

  it("exposes only a rounded location on the public listing", async () => {
    await as("anon");
    const { rows } = await db.query<Record<string, unknown>>(
      "select * from public.listings where id = $1",
      [A_PUB],
    );
    expect(rows[0]).toMatchObject({ approx_lat: "41.26", approx_lng: "-95.93" });
    expect(JSON.stringify(rows[0])).not.toMatch(/Secret|41\.2567|95\.9345/);
  });

  it("re-rounds the public location when the owner moves the pin", async () => {
    await as("authenticated", A);
    await db.query(
      "update public.listing_private_address set lat = 41.5, lng = -96.1 where listing_id = $1",
      [A_PUB],
    );
    const { rows } = await db.query<{ approx_lat: string }>(
      "select approx_lat from public.listings where id = $1",
      [A_PUB],
    );
    expect(rows[0]?.approx_lat).toBe("41.50");
  });
});

describe("child tables (photos, pricing, discount tiers, availability, handoff)", () => {
  const tables = [
    "listing_photos",
    "listing_pricing",
    "listing_discount_tiers",
    "listing_availability",
    "listing_handoff",
  ];

  it.each(tables)("%s: public sees published listings' rows only", async (t) => {
    await as("anon");
    const { rows } = await db.query<{ listing_id: string }>(`select listing_id from public.${t}`);
    expect(rows.map((r) => r.listing_id)).toEqual([A_PUB]);
  });

  it.each(tables)("%s: owner sees draft rows, other users do not", async (t) => {
    await as("authenticated", A);
    expect((await db.query(`select 1 from public.${t}`)).rows).toHaveLength(2);
    await as("authenticated", B);
    expect((await db.query(`select 1 from public.${t}`)).rows).toHaveLength(1);
  });

  it("blocks anonymous and cross-owner writes", async () => {
    await as("anon");
    await expect(
      db.query("update public.listing_pricing set daily_rate_cents = 1"),
    ).rejects.toThrow(/permission denied/);
    await as("authenticated", B);
    const upd = await db.query("update public.listing_pricing set daily_rate_cents = 1");
    expect(upd.affectedRows).toBe(0);
    await expect(
      db.query(
        "insert into public.listing_photos (listing_id, storage_path, position) values ($1, 'b/x.webp', 5)",
        [A_PUB],
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      db.query(
        "insert into public.listing_availability (listing_id, starts_on, ends_on) values ($1, '2027-02-01', '2027-02-02')",
        [A_PUB],
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      db.query("insert into public.listing_discount_tiers values ($1, 5, 500)", [A_PUB]),
    ).rejects.toThrow(/row-level security/);
  });

  it("lets owners write child rows of drafts only; published edits go through the RPCs", async () => {
    await as("authenticated", A);
    const upd = await db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [
      A_PUB,
    ]);
    expect(upd.affectedRows).toBe(0);
    await expect(
      db.query(
        "insert into public.listing_photos (listing_id, storage_path, position) values ($1, 'a/x.webp', 5)",
        [A_PUB],
      ),
    ).rejects.toThrow(/row-level security/);
    const draft = await db.query("update public.listing_pricing set daily_rate_cents = 1 where listing_id = $1", [
      A_DRAFT,
    ]);
    expect(draft.affectedRows).toBe(1);
  });

  it("limits photos to the configured maximum (4)", async () => {
    await as("authenticated", A);
    for (let i = 1; i < 4; i++) {
      await db.query(
        "insert into public.listing_photos (listing_id, storage_path, position) values ($1, $2, $3)",
        [A_DRAFT, `a/p${i}.webp`, i],
      );
    }
    await expect(
      db.query(
        "insert into public.listing_photos (listing_id, storage_path, position) values ($1, 'a/p9.webp', 9)",
        [A_DRAFT],
      ),
    ).rejects.toThrow(/at most 4 photos/);
  });

  it("caps the delivery trip fee at the configured maximum", async () => {
    await as("authenticated", A);
    await expect(
      db.query(
        "update public.listing_handoff set delivery_enabled = true, trip_fee_cents = 999999, delivery_radius_miles = 10 where listing_id = $1",
        [A_DRAFT],
      ),
    ).rejects.toThrow(/delivery fee cannot exceed/);
    await db.query(
      "update public.listing_handoff set delivery_enabled = true, trip_fee_cents = 1500, delivery_radius_miles = 10 where listing_id = $1",
      [A_DRAFT],
    );
  });
});

describe("saved_listings", () => {
  it("lets users save published listings and see only their own saves", async () => {
    await as("authenticated", A);
    await db.query("insert into public.saved_listings (user_id, listing_id) values ($1, $2)", [
      A,
      B_PUB,
    ]);
    await as("authenticated", B);
    await db.query("insert into public.saved_listings (user_id, listing_id) values ($1, $2)", [
      B,
      A_PUB,
    ]);
    expect(
      (await db.query<{ user_id: string }>("select user_id from public.saved_listings")).rows.map(
        (r) => r.user_id,
      ),
    ).toEqual([B]);
  });

  it("refuses saving as someone else, saving a draft, and deleting someone else's save", async () => {
    await as("authenticated", B);
    await expect(
      db.query("insert into public.saved_listings (user_id, listing_id) values ($1, $2)", [
        A,
        B_PUB,
      ]),
    ).rejects.toThrow(/row-level security/);
    await expect(
      db.query("insert into public.saved_listings (user_id, listing_id) values ($1, $2)", [
        B,
        A_DRAFT,
      ]),
    ).rejects.toThrow(/row-level security/);
    await asSuperuser();
    await db.query("insert into public.saved_listings (user_id, listing_id) values ($1, $2)", [
      A,
      B_PUB,
    ]);
    await as("authenticated", B);
    expect((await db.query("delete from public.saved_listings")).affectedRows).toBe(0);
  });

  it("is closed to anonymous users", async () => {
    await as("anon");
    await expect(db.query("select * from public.saved_listings")).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("account_has_related_data", () => {
  it("reports data for an owner and none for an empty account, to the service role only", async () => {
    await asSuperuser();
    await db.exec(
      `insert into auth.users (id, email) values ('00000000-0000-4000-8000-00000000000c', 'c@example.com')`,
    );
    await as("service_role");
    const has = await db.query<{ r: boolean }>("select public.account_has_related_data($1) r", [A]);
    const none = await db.query<{ r: boolean }>(
      "select public.account_has_related_data('00000000-0000-4000-8000-00000000000c') r",
    );
    expect([has.rows[0]?.r, none.rows[0]?.r]).toEqual([true, false]);
    await as("authenticated", A);
    await expect(db.query("select public.account_has_related_data($1)", [A])).rejects.toThrow(
      /permission denied/,
    );
  });
});
