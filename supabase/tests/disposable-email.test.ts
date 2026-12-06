// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec("create role anon; create role authenticated; create role supabase_auth_admin;");
  await db.exec(readFileSync(join(process.cwd(), "supabase", "migrations", "20270106120800_disposable_email_hook.sql"), "utf8"));
});

afterAll(async () => {
  await db.close();
});

async function check(email: string) {
  const result = await db.query<{ result: unknown }>(
    "select public.hook_block_disposable_email($1::jsonb) as result",
    [JSON.stringify({ user: { email } })],
  );
  return result.rows[0]?.result;
}

it.each(["user@mailinator.com", "USER@MAILINATOR.COM", "user@sub.33mail.com"])(
  "refuses a new disposable address %s",
  async (email) => {
    expect(await check(email)).toEqual({
      error: { http_code: 400, message: "Please use a permanent email address." },
    });
  },
);

it.each(["user@outlook.com", "user@icloud.com", "user@company.example", "user@notmailinator.example"])(
  "allows a permanent address %s",
  async (email) => {
    expect(await check(email)).toEqual({});
  },
);

it("does not allow public callers to invoke the hook or read its data", async () => {
  const result = await db.query<{ can_run: boolean; can_read: boolean }>(
    `select has_function_privilege('anon', 'public.hook_block_disposable_email(jsonb)', 'execute') as can_run,
            has_table_privilege('anon', 'public.disposable_email_domain_lists', 'select') as can_read`,
  );
  expect(result.rows[0]).toEqual({ can_run: false, can_read: false });
});
