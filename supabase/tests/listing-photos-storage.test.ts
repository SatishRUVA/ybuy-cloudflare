// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** Storage policies of the listing-photos bucket, on the real migrations (PGlite). */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const PUB = "30000000-0000-4000-8000-000000000001";
const DRAFT = "30000000-0000-4000-8000-000000000003";
const THEIRS = "30000000-0000-4000-8000-000000000004";
let db: PGlite;
let snapshot: File | Blob;

async function as(role: "anon" | "authenticated", userId?: string) {
  const claims = userId ? JSON.stringify({ sub: userId, role }) : "";
  await db.exec(
    `reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`,
  );
}
const insert = (name: string) =>
  db.query("insert into storage.objects (bucket_id, name) values ('listing-photos', $1)", [name]);
const visible = async () =>
  (await db.query<{ name: string }>("select name from storage.objects order by name")).rows.map(
    (r) => r.name,
  );

beforeAll(async () => {
  const seed = new PGlite();
  await seed.exec(readFileSync(join(__dirname, "supabase-shim.sql"), "utf8"));
  for (const file of readdirSync(join(root, "migrations"))
    .filter((f) => !f.includes("_extension_"))
    .sort()) {
    await seed.exec(readFileSync(join(root, "migrations", file), "utf8"));
  }
  snapshot = await seed.dumpDataDir("none");
  await seed.close();
});

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values
      ('${OWNER}', 'owner@example.com', now()), ('${OTHER}', 'other@example.com', now());
    update public.categories set id = '10000000-0000-4000-8000-000000000001' where slug = 'tools';
  `);
  for (const [id, status, owner] of [
    [PUB, "published", OWNER],
    [DRAFT, "draft", OWNER],
    [THEIRS, "published", OTHER],
  ] as const) {
    await db.query(
      `insert into public.listings (id, owner_id, category_id, title, status, approx_area)
       values ($1, $2, '10000000-0000-4000-8000-000000000001', 'Item', $3, 'Dundee')`,
      [id, owner, status],
    );
  }
  await db.exec(`
    insert into storage.objects (bucket_id, name) values
      ('listing-photos', '${PUB}/p1/w640.webp'),
      ('listing-photos', '${DRAFT}/p1/w640.webp'),
      ('listing-photos', '${THEIRS}/p1/w640.webp');
  `);
});

afterEach(async () => {
  await db.close();
});

describe("listing-photos bucket policies", () => {
  it("lets anonymous visitors read photos of published listings only", async () => {
    await as("anon");
    expect(await visible()).toEqual([`${PUB}/p1/w640.webp`, `${THEIRS}/p1/w640.webp`]);
  });

  it("shows photos of closed listings to renters (both folder layouts), not paused or draft ones", async () => {
    const CLOSED = "30000000-0000-4000-8000-000000000005";
    const PAUSED = "30000000-0000-4000-8000-000000000006";
    for (const [id, status] of [
      [CLOSED, "closed"],
      [PAUSED, "paused"],
    ] as const) {
      await db.query(
        `insert into public.listings (id, owner_id, category_id, title, status, approx_area)
         values ($1, $2, '10000000-0000-4000-8000-000000000001', 'Item', $3, 'Dundee')`,
        [id, OWNER, status],
      );
    }
    await db.exec(`
      insert into storage.objects (bucket_id, name) values
        ('listing-photos', '${CLOSED}/p1/w640.webp'),
        ('listing-photos', '${PAUSED}/p1/w640.webp'),
        ('listing-photos', '${OWNER}/${CLOSED}/p1/w640.webp'),
        ('listing-photos', '${OWNER}/${PAUSED}/p1/w640.webp');
    `);
    await as("anon");
    const names = await visible();
    expect(names).toContain(`${CLOSED}/p1/w640.webp`);
    expect(names).toContain(`${OWNER}/${CLOSED}/p1/w640.webp`);
    expect(names).not.toContain(`${PAUSED}/p1/w640.webp`);
    expect(names).not.toContain(`${OWNER}/${PAUSED}/p1/w640.webp`);
  });

  it("keeps draft photos from other signed-in users, and shows them to the owner", async () => {
    await as("authenticated", OTHER);
    expect(await visible()).toEqual([`${PUB}/p1/w640.webp`, `${THEIRS}/p1/w640.webp`]);
    await as("authenticated", OWNER);
    expect(await visible()).toContain(`${DRAFT}/p1/w640.webp`);
  });

  it("lets owners upload into their own listings' folders, drafts included", async () => {
    await as("authenticated", OWNER);
    await insert(`${PUB}/p2/w640.webp`);
    await insert(`${DRAFT}/p2/w640.webp`);
  });

  it("accepts JPEG MIME uploads in the bucket and the owner's .webp variant folder", async () => {
    // MIME validation lives in Storage's API, not in storage.objects' RLS.
    const { rows } = await db.query<{ accepted: boolean }>(
      `select 'image/jpeg' = any(allowed_mime_types) as accepted
       from storage.buckets where id = 'listing-photos'`,
    );
    expect(rows[0]?.accepted).toBe(true);
    await as("authenticated", OWNER);
    const name = `${OWNER}/${DRAFT}/jpeg/w640.webp`;
    await insert(name);
    expect(await visible()).toContain(name);
  });

  it("refuses uploads into someone else's listing, unknown folders and anonymous uploads", async () => {
    await as("authenticated", OWNER);
    await expect(insert(`${THEIRS}/p2/w640.webp`)).rejects.toThrow(/row-level security/);
    await expect(insert(`${OWNER}/p2/w640.webp`)).rejects.toThrow(/row-level security/);
    await as("anon");
    await expect(insert(`${PUB}/p3/w640.webp`)).rejects.toThrow();
  });

  it("lets owners delete only inside their own folders", async () => {
    await as("authenticated", OWNER);
    const mine = await db.query("delete from storage.objects where name = $1", [
      `${PUB}/p1/w640.webp`,
    ]);
    const theirs = await db.query("delete from storage.objects where name = $1", [
      `${THEIRS}/p1/w640.webp`,
    ]);
    expect(mine.affectedRows).toBe(1);
    expect(theirs.affectedRows).toBe(0);
    await as("anon");
    const anon = await db.query("delete from storage.objects").catch(() => null);
    expect(anon?.affectedRows ?? 0).toBe(0);
  });

  it("does not let other users replace or delete a listing's photos", async () => {
    await as("authenticated", OTHER);
    const upd = await db.query("update storage.objects set name = name || 'x' where name = $1", [
      `${PUB}/p1/w640.webp`,
    ]);
    const del = await db.query("delete from storage.objects where name = $1", [
      `${PUB}/p1/w640.webp`,
    ]);
    expect(upd.affectedRows).toBe(0);
    expect(del.affectedRows).toBe(0);
  });
});
