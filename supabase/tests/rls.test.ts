// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Row-level security tests for supabase/migrations, run in-process on PGlite (real Postgres in
 * WASM) against a shim of Supabase's auth/storage schemas. The same rules are covered for a real
 * stack by supabase/tests/database/profiles_rls.test.sql (`supabase test db`).
 */
const root = join(__dirname, "..");
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

let db: PGlite;
let snapshot: File | Blob;

// Migrate once, snapshot the data directory, and restore it for each test (fast + isolated).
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

async function as(role: "anon" | "authenticated", userId?: string) {
  const claims = userId ? JSON.stringify({ sub: userId, role }) : "";
  await db.exec(
    `reset role; select set_config('request.jwt.claims', '${claims}', false); set role ${role};`,
  );
}
async function asSuperuser() {
  await db.exec("reset role; select set_config('request.jwt.claims', '', false);");
}

async function createUser(
  id: string,
  email: string,
  opts: { confirmed?: boolean; meta?: object } = {},
) {
  await asSuperuser();
  await db.query(
    "insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values ($1, $2, $3, $4)",
    [
      id,
      email,
      opts.confirmed === false ? null : new Date().toISOString(),
      JSON.stringify(opts.meta ?? {}),
    ],
  );
}

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await createUser(A, "alice@example.com", { meta: { given_name: "Alice", family_name: "Ng" } });
  await createUser(B, "bob@example.com", { meta: { full_name: "Bob van Dyke" } });
});

afterEach(async () => {
  await db.close();
});

describe("profiles: creation", () => {
  it("creates a profile per auth user and pre-fills names from provider metadata", async () => {
    const { rows } = await db.query<{ id: string; first_name: string; last_name: string }>(
      "select id, first_name, last_name from public.profiles order by first_name",
    );
    expect(rows).toEqual([
      { id: A, first_name: "Alice", last_name: "Ng" },
      { id: B, first_name: "Bob", last_name: "van Dyke" },
    ]);
  });
});

describe("profiles: row-level security", () => {
  it("lets a user read only their own profile", async () => {
    await as("authenticated", A);
    const { rows } = await db.query<{ id: string }>("select id from public.profiles");
    expect(rows.map((r) => r.id)).toEqual([A]);
  });

  it("denies anonymous reads", async () => {
    await as("anon");
    await expect(db.query("select * from public.profiles")).rejects.toThrow(/permission denied/);
  });

  it("lets a user update their own profile but not someone else's", async () => {
    await as("authenticated", A);
    const own = await db.query("update public.profiles set city = 'Omaha' where id = $1", [A]);
    const other = await db.query("update public.profiles set city = 'Omaha' where id = $1", [B]);
    expect(own.affectedRows).toBe(1);
    expect(other.affectedRows).toBe(0);
  });

  it("blocks moving a row to another user id", async () => {
    await as("authenticated", A);
    await expect(
      db.query("update public.profiles set id = $1 where id = $2", [B, A]),
    ).rejects.toThrow(/permission denied/);
  });

  it("does not let clients insert or delete profiles", async () => {
    await as("authenticated", A);
    await expect(db.query("insert into public.profiles (id) values ($1)", [A])).rejects.toThrow(
      /permission denied/,
    );
    await expect(db.query("delete from public.profiles where id = $1", [A])).rejects.toThrow(
      /permission denied/,
    );
  });

  it.each(["terms_accepted_at", "onboarding_completed_at", "owner_enabled_at", "created_at"])(
    "does not let clients write server-managed column %s",
    async (column) => {
      await as("authenticated", A);
      await expect(
        db.query(`update public.profiles set ${column} = now() where id = $1`, [A]),
      ).rejects.toThrow(/permission denied/);
    },
  );

  it("only accepts avatar paths inside the user's own folder", async () => {
    await as("authenticated", A);
    await db.query("update public.profiles set avatar_path = $1 where id = $2", [
      `${A}/avatar-1.webp`,
      A,
    ]);
    await expect(
      db.query("update public.profiles set avatar_path = $1 where id = $2", [
        `${B}/avatar-1.webp`,
        A,
      ]),
    ).rejects.toThrow(/check constraint/);
  });
});

describe("profiles: server-managed fields", () => {
  it("stamps terms acceptance time and refuses withdrawal", async () => {
    await as("authenticated", A);
    const { rows } = await db.query<{ terms_accepted_at: Date | null }>(
      "update public.profiles set accepted_terms_version = '2026-11' where id = $1 returning terms_accepted_at",
      [A],
    );
    expect(rows[0]?.terms_accepted_at).toBeInstanceOf(Date);
    await expect(
      db.query("update public.profiles set accepted_terms_version = null where id = $1", [A]),
    ).rejects.toThrow(/cannot be withdrawn/);
  });

  it("completes onboarding only with a verified email, name, location and terms", async () => {
    await as("authenticated", A);
    const partial = await db.query<{ onboarding_completed_at: Date | null }>(
      "update public.profiles set city = 'Omaha', postal_code = '68132' where id = $1 returning onboarding_completed_at",
      [A],
    );
    expect(partial.rows[0]?.onboarding_completed_at).toBeNull();
    const done = await db.query<{ onboarding_completed_at: Date | null }>(
      "update public.profiles set accepted_terms_version = '2026-11' where id = $1 returning onboarding_completed_at",
      [A],
    );
    expect(done.rows[0]?.onboarding_completed_at).toBeInstanceOf(Date);
  });

  it("does not complete onboarding while the email is unverified", async () => {
    const C = "00000000-0000-4000-8000-00000000000c";
    await createUser(C, "carol@example.com", { confirmed: false, meta: { name: "Carol Diaz" } });
    await as("authenticated", C);
    const { rows } = await db.query<{ onboarding_completed_at: Date | null }>(
      `update public.profiles set city = 'Omaha', postal_code = '68132', accepted_terms_version = '2026-11'
       where id = $1 returning onboarding_completed_at`,
      [C],
    );
    expect(rows[0]?.onboarding_completed_at).toBeNull();
  });

  it("enables owner capability the first time the user switches to Owning", async () => {
    await as("authenticated", A);
    const first = await db.query<{ owner_enabled_at: Date }>(
      "update public.profiles set active_mode = 'owning' where id = $1 returning owner_enabled_at",
      [A],
    );
    const stamp = first.rows[0]?.owner_enabled_at;
    expect(stamp).toBeInstanceOf(Date);
    const back = await db.query<{ owner_enabled_at: Date; active_mode: string }>(
      "update public.profiles set active_mode = 'renting' where id = $1 returning owner_enabled_at, active_mode",
      [A],
    );
    expect(back.rows[0]).toEqual({ owner_enabled_at: stamp, active_mode: "renting" });
  });
});

describe("account linking guard", () => {
  it("reports no conflict for a unique email", async () => {
    await as("authenticated", A);
    const { rows } = await db.query<{ c: boolean }>("select public.account_email_conflict() as c");
    expect(rows[0]?.c).toBe(false);
  });

  it("reports a conflict when another account's identity uses the same email", async () => {
    const D = "00000000-0000-4000-8000-00000000000d";
    await createUser(D, null as unknown as string, { confirmed: false });
    await db.query("update auth.users set email = 'ALICE@example.com' where id = $1", [D]);
    await as("authenticated", D);
    const { rows } = await db.query<{ c: boolean }>("select public.account_email_conflict() as c");
    expect(rows[0]?.c).toBe(true);
  });

  it("is not callable anonymously", async () => {
    await as("anon");
    await expect(db.query("select public.account_email_conflict()")).rejects.toThrow(
      /permission denied/,
    );
  });
});

describe("avatars bucket policies", () => {
  it("lets a user upload only inside their own folder", async () => {
    await as("authenticated", A);
    await db.query("insert into storage.objects (bucket_id, name) values ('avatars', $1)", [
      `${A}/a.webp`,
    ]);
    await expect(
      db.query("insert into storage.objects (bucket_id, name) values ('avatars', $1)", [
        `${B}/a.webp`,
      ]),
    ).rejects.toThrow(/row-level security/);
  });

  it("hides and protects other users' objects", async () => {
    await as("authenticated", B);
    await db.query("insert into storage.objects (bucket_id, name) values ('avatars', $1)", [
      `${B}/b.webp`,
    ]);
    await as("authenticated", A);
    const seen = await db.query("select name from storage.objects");
    const removed = await db.query("delete from storage.objects where name = $1", [`${B}/b.webp`]);
    expect(seen.rows).toEqual([]);
    expect(removed.affectedRows).toBe(0);
  });

  it("caps uploads at 1 MB of WebP/JPEG", async () => {
    const { rows } = await db.query<{
      file_size_limit: number;
      allowed_mime_types: string[];
      public: boolean;
    }>(
      "select file_size_limit, allowed_mime_types, public from storage.buckets where id = 'avatars'",
    );
    expect(rows[0]).toEqual({
      file_size_limit: 1048576,
      allowed_mime_types: ["image/webp", "image/jpeg"],
      public: true,
    });
  });
});
