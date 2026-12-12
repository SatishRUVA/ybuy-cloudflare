// @vitest-environment node
import { OTHER, OWNER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 8b messaging: parties only, role labels, phone redaction, rate limit, reports, unread. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
});
afterEach(async () => {
  await t.db.close();
});

async function paid() {
  const id = await book(t);
  await confirm(t, id);
  return id;
}
const send = async (who: string, id: string, body: string) => {
  await t.as("authenticated", who);
  return t.one<{ id: number; body: string; redacted: boolean; role: string; mine: boolean }>(
    "select public.send_message($1, $2) as r",
    [id, body],
  );
};
const unread = async (who: string) => {
  await t.as("authenticated", who);
  return t.one<{ messages: number; notifications: number }>("select public.get_viewer_unread() as r");
};

it("sends between the two parties with role labels", async () => {
  const id = await paid();
  const m = await send(RENTER, id, "Is the tent clean?");
  expect(m).toMatchObject({ role: "renter", mine: true, redacted: false });
  expect((await send(OWNER, id, "Yes!")).role).toBe("owner");
  const list = await t.one<{ viewerRole: string; otherRole: string; messages: { role: string }[] }>(
    "select public.list_messages($1) as r",
    [id],
  );
  expect(list).toMatchObject({ viewerRole: "owner", otherRole: "renter" });
  expect(list.messages.map((x) => x.role)).toEqual(["renter", "owner"]);
});

it("refuses outsiders, unpaid bookings and signed-out callers", async () => {
  const id = await paid();
  await t.as("authenticated", OTHER);
  await t.fails("select public.send_message($1, 'hi')", /booking_not_found/, [id]);
  await t.fails("select public.list_messages($1)", /booking_not_found/, [id]);
  const pending = await book(t, { start: 8, end: 9 });
  await t.as("authenticated", RENTER);
  await t.fails("select public.send_message($1, 'hi')", /thread_closed/, [pending]);
  await t.as("authenticated");
  await t.fails("select public.send_message($1, 'hi')", /unauthorized/, [id]);
});

it("hides real phone formats and leaves dates, money and references alone", async () => {
  const id = await paid();
  const m = await send(RENTER, id, "Call me on +1 (555) 123-4567 or 555.987.6543 ok");
  expect(m.redacted).toBe(true);
  expect(m.body).toBe("Call me on [phone hidden] or [phone hidden] ok");
  const plain = "Pickup 2026-12-05, deposit $1,000,000, ref 60000000-0000-4000-8000-000000000001, 2 units";
  const k = await send(RENTER, id, plain);
  expect(k).toMatchObject({ redacted: false, body: plain });
});

it("validates length and rate limits", async () => {
  const id = await paid();
  await t.as("authenticated", RENTER);
  await t.fails("select public.send_message($1, '   ')", /invalid_message/, [id]);
  await t.fails("select public.send_message($1, $2)", /invalid_message/, [id, "x".repeat(2001)]);
  await t.as("superuser");
  await t.db.exec("update public.platform_config set message_rate_limit_per_minute = 2");
  await send(RENTER, id, "one");
  await send(RENTER, id, "two");
  await t.fails("select public.send_message($1, 'three')", /rate_limited/, [id]);
});

it("tracks unread per user and clears on read", async () => {
  const id = await paid();
  await send(RENTER, id, "hello");
  await send(RENTER, id, "anyone?");
  expect((await unread(OWNER)).messages).toBe(2);
  await t.db.query("select public.mark_thread_read($1)", [id]);
  expect((await unread(OWNER)).messages).toBe(0);
  expect((await unread(RENTER)).messages).toBe(0);
  expect(await t.one<unknown[]>("select public.list_threads() as r")).toHaveLength(1);
});

it("records recipient read receipts without marking the reader's own messages", async () => {
  const id = await paid();
  const sent = await send(RENTER, id, "hello");
  await send(OWNER, id, "reply");
  const thread = await t.one<{ threadId: string; messages: { id: number; readAt: string | null }[] }>(
    "select public.list_messages($1) as r", [id],
  );
  expect(thread.messages.map((m) => m.readAt)).toEqual([null, null]);
  await t.db.query("select public.mark_message_thread_read($1)", [thread.threadId]);
  const after = await t.one<{ messages: { id: number; readAt: string | null }[] }>(
    "select public.list_messages($1) as r", [id],
  );
  expect(after.messages.find((m) => m.id === sent.id)?.readAt).toBeTruthy();
  expect(after.messages[1]?.readAt).toBeNull();
  await t.as("authenticated", OTHER);
  await t.fails("select public.mark_message_thread_read($1)", /booking_not_found/, [thread.threadId]);
});

it("limits private typing presence to unblocked thread parties", async () => {
  const id = await paid();
  await send(RENTER, id, "hello");
  const thread = await t.one<{ threadId: string }>("select public.list_messages($1) as r", [id]);
  const topic = `thread:${thread.threadId}`;
  expect(await t.one<boolean>("select public.message_presence_allowed($1) as r", [topic])).toBe(true);
  await t.as("authenticated", OTHER);
  expect(await t.one<boolean>("select public.message_presence_allowed($1) as r", [topic])).toBe(false);
  await t.as("authenticated", OWNER);
  await t.db.query("select public.block_user($1)", [RENTER]);
  expect(await t.one<boolean>("select public.message_presence_allowed($1) as r", [topic])).toBe(false);
});

it("allows only booking parties to attach their own uploaded photos and refuses blocked sends", async () => {
  const id = await paid();
  const path = `${id}/${RENTER}/photo.webp`;
  await t.as("authenticated", RENTER);
  await t.db.query("insert into storage.objects (bucket_id, name) values ('message-photos', $1)", [path]);
  const photo = await t.one<{ photoPath: string }>("select public.send_message_photo($1, $2) as r", [id, path]);
  expect(photo.photoPath).toBe(path);
  await t.as("authenticated", OTHER);
  expect((await t.db.query("select 1 from storage.objects where bucket_id = 'message-photos'")).rows).toHaveLength(0);
  await t.fails("select public.send_message_photo($1, $2)", /booking_not_found/, [id, path]);
  await t.as("authenticated", OWNER);
  await t.fails("select public.send_message_photo($1, $2)", /invalid_request/, [id, path]);
  await t.db.query("select public.block_user($1)", [RENTER]);
  await t.as("authenticated", RENTER);
  await t.fails("select public.send_message_photo($1, $2)", /blocked_pair/, [id, path]);
  await expect(t.db.query("insert into storage.objects (bucket_id, name) values ('message-photos', $1)", [`${id}/${RENTER}/other.webp`])).rejects.toThrow();
});

it("keeps the photo bucket size limit in sync with platform config", async () => {
  await t.as("superuser");
  await t.db.exec("update public.platform_config set message_photo_max_bytes = 4000000");
  expect(await t.one<number>("select file_size_limit as r from storage.buckets where id = 'message-photos'")).toBe(4000000);
});

it("reports a message once, not your own, and RLS limits reads to the parties", async () => {
  const id = await paid();
  const m = await send(RENTER, id, "rude words");
  await t.fails("select public.report_message($1, 'bad')", /own_message/, [m.id]);
  await t.as("authenticated", OWNER);
  await t.db.query("select public.report_message($1, 'abusive')", [m.id]);
  await t.db.query("select public.report_message($1, 'abusive again')", [m.id]);
  await t.fails("select public.report_message($1, '')", /invalid_request/, [m.id]);
  expect((await t.db.query("select 1 from public.messages")).rows).toHaveLength(1);
  await t.as("superuser");
  expect((await t.db.query("select 1 from public.message_reports")).rows).toHaveLength(1);
  await t.as("authenticated", OTHER);
  expect((await t.db.query("select 1 from public.messages")).rows).toHaveLength(0);
  await t.fails("select public.report_message($1, 'x')", /message_not_found/, [m.id]);
  await t.as("authenticated", OWNER);
  await t.fails("insert into public.messages (thread_id, sender_id, body) select thread_id, sender_id, 'x' from public.messages", /permission denied/);
});
