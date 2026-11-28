// @vitest-environment node
import { OTHER, OWNER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 8b notifications: event mapping, preferences, critical emails, unread counts, reminders. */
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

const notes = async (type: string) => {
  await t.as("superuser");
  return (
    await t.db.query<{ user_id: string }>("select user_id from public.notifications where type = $1 order by id", [type])
  ).rows;
};
const emails = async () => {
  await t.as("superuser");
  return (
    await t.db.query<{ recipient_id: string }>(
      "select recipient_id from public.notification_emails where kind = 'notification'",
    )
  ).rows;
};
const log = async (id: string, kind: string, actor: string | null = null) => {
  await t.as("superuser");
  await t.db.query("select public.log_booking_event($1, $2, $3)", [id, kind, actor]);
};
const unread = async (who: string) => {
  await t.as("authenticated", who);
  return (await t.one<{ notifications: number }>("select public.get_viewer_unread() as r")).notifications;
};

it("confirming a booking notifies both parties in app, with no email", async () => {
  const id = await book(t);
  await confirm(t, id);
  expect((await notes("booking_update")).map((x) => x.user_id).sort()).toEqual([OWNER, RENTER].sort());
  expect(await emails()).toHaveLength(0);
});

it("critical events email the right people once each", async () => {
  const id = await book(t);
  await confirm(t, id);
  await log(id, "hold_requires_action");
  await log(id, "condition:damage", OWNER); // Phase 9d: no longer mapped (damage_claim_filed is)
  await log(id, "damage_claim_filed", OWNER);
  await log(id, "status:cancelled", RENTER);
  const mail = await emails();
  expect(mail.filter((e) => e.recipient_id === RENTER)).toHaveLength(2); // hold + damage
  expect(mail.filter((e) => e.recipient_id === OWNER)).toHaveLength(1); // cancelled by the renter
  expect(await notes("damage_reported")).toEqual([]);
  expect((await notes("damage_claim")).map((x) => x.user_id)).toEqual([RENTER]);
});

it("non-critical in-app preferences are honoured; critical ones are locked", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  await t.db.query("select public.set_notification_preference('handoff_progress', false)");
  await t.fails("select public.set_notification_preference('no_show', false)", /critical_locked/);
  await t.fails("select public.set_notification_preference('nope', false)", /invalid_request/);
  await log(id, "on_my_way", OWNER);
  expect(await notes("handoff_progress")).toHaveLength(0);
  await log(id, "no_show");
  expect(await notes("no_show")).toHaveLength(2);
  await t.as("authenticated", RENTER);
  const prefs = await t.one<{ type: string; inApp: boolean; critical: boolean; email: boolean }[]>(
    "select public.get_notification_preferences() as r",
  );
  expect(prefs.find((p) => p.type === "handoff_progress")).toMatchObject({ inApp: false, critical: false, email: false });
  expect(prefs.find((p) => p.type === "no_show")).toMatchObject({ inApp: true, critical: true, email: true });
});

it("lists, counts and marks read only the caller's own", async () => {
  const id = await book(t);
  await confirm(t, id);
  await log(id, "status:ready");
  expect(await unread(RENTER)).toBe(2);
  const list = await t.one<{ items: { id: number; title: string }[] }>("select public.list_notifications() as r");
  expect(list.items).toHaveLength(2);
  await t.db.query("select public.mark_notifications_read($1::bigint[])", [[list.items[0]!.id]]);
  expect(await unread(RENTER)).toBe(1);
  expect(await unread(OTHER)).toBe(0);
  await t.as("authenticated", RENTER);
  expect(await t.one<number>("select public.mark_notifications_read() as r")).toBe(1);
  expect(await unread(RENTER)).toBe(0);
  expect(await unread(OWNER)).toBe(2);
});

it("day-before reminder is logged once per leg and emailed to both", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("superuser");
  await t.db.query(
    "update public.booking_legs set window_start = now() + interval '5 hours', window_end = now() + interval '6 hours' where booking_id = $1 and leg = 'pickup'",
    [id],
  );
  await t.as("service_role");
  expect(await t.one<number>("select public.log_handoff_reminders() as r")).toBe(1);
  expect(await t.one<number>("select public.log_handoff_reminders() as r")).toBe(0);
  expect(await notes("handoff_reminder")).toHaveLength(2);
  expect(await emails()).toHaveLength(2);
  await t.as("authenticated", RENTER);
  await t.fails("select public.log_handoff_reminders()", /permission denied|forbidden/);
});

it("queued notification emails are claimed with their copy", async () => {
  const id = await book(t);
  await confirm(t, id);
  await log(id, "no_show");
  await t.as("service_role");
  const claimed = await t.one<{ kind: string; title: string; notificationType: string }[]>(
    "select public.claim_notification_emails(50) as r",
  );
  const mine = claimed.filter((c) => c.kind === "notification");
  expect(mine).toHaveLength(2);
  expect(mine[0]).toMatchObject({ notificationType: "no_show", title: "Handoff marked as a no-show" });
});

it("when the quota is short, hold confirmation goes first, then no-show, then the rest", async () => {
  const id = await book(t);
  await confirm(t, id);
  await log(id, "status:ready"); // in app only
  await log(id, "handoff_reminder"); // critical, lowest priority
  await log(id, "no_show");
  await log(id, "hold_requires_action");
  await t.as("superuser");
  await t.db.exec("update public.platform_config set email_daily_limit = 1");
  await t.as("service_role");
  const first = await t.one<{ notificationType?: string }[]>("select public.claim_notification_emails(50) as r");
  expect(first.map((e) => e.notificationType)).toEqual(["hold_needs_action"]);
  await t.as("superuser");
  await t.db.exec("update public.platform_config set email_daily_limit = 3");
  await t.as("service_role");
  const next = await t.one<{ notificationType?: string }[]>("select public.claim_notification_emails(50) as r");
  expect(next.map((e) => e.notificationType)).toEqual(["no_show", "no_show"]);
});
