// @vitest-environment node
import { LISTING, OTHER, OWNER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

let snapshot: File | Blob;
let t: Db;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.exec(`
    insert into public.zip_centroids (zip, lat, lng)
      values ('68102', 41.2565, -95.9345), ('68103', 41.26, -95.94);
    update public.profiles set first_name = 'Olive', last_name = 'Owner', city = 'Omaha', postal_code = '68102',
      accepted_terms_version = 'test',
      onboarding_completed_at = now() where id = '${OWNER}';
    update public.profiles set first_name = 'Rita', last_name = 'Renter', city = 'Omaha', postal_code = '68103',
      accepted_terms_version = 'test',
      onboarding_completed_at = now() where id = '${RENTER}';
    update public.profiles set first_name = 'Otto', city = 'Omaha', postal_code = '68102',
      accepted_terms_version = 'test',
      onboarding_completed_at = now() where id = '${OTHER}';
    insert into public.listing_private_address
      (listing_id, street_address, city, region, postal_code, lat, lng)
      values ('${LISTING}', '1 Main St', 'Omaha', 'NE', '68102', 41.2565, -95.9345);
  `);
});

afterEach(async () => {
  await t.db.close();
});

it("blocks both directions from messaging, booking, and request replies; hides the blocker's discovery results", async () => {
  const booking = await book(t);
  await confirm(t, booking);
  await t.as("authenticated", RENTER);
  const message = await t.one<{ id: number }>("select public.send_message($1, 'Before block') as r", [booking]);
  const request = await t.one<{ id: string }>(
    "select public.create_item_request('Need a tent', null, null, '68102') as r",
  );

  await t.as("authenticated", OWNER);
  const preview = await t.one<{ bookings: { id: string; listingTitle: string }[]; blockedByViewer: boolean }>(
    "select public.blocked_pair_bookings($1) as r", [RENTER],
  );
  expect(preview).toMatchObject({ blockedByViewer: false, bookings: [{ id: booking, listingTitle: "Party tent" }] });
  const blocked = await t.one<{ bookings: { id: string }[]; blockedByViewer: boolean }>(
    "select public.block_user($1) as r", [RENTER],
  );
  expect(blocked).toMatchObject({ blockedByViewer: true, bookings: [{ id: booking }] });
  await t.fails("select public.reply_to_item_request($1, $2)", /blocked_pair/, [request.id, LISTING]);
  const ownerThread = await t.one<{ blocked: boolean; blockedByViewer: boolean; messages: { id: number }[] }>(
    "select public.list_messages($1) as r", [booking],
  );
  expect(ownerThread).toMatchObject({ blocked: true, blockedByViewer: true, messages: [{ id: message.id }] });
  await expect(book(t, { start: 8, end: 9 })).rejects.toThrow(/blocked_pair/);
  await t.as("authenticated", RENTER);
  const renterThread = await t.one<{ blocked: boolean; blockedByViewer: boolean; messages: { id: number }[] }>(
    "select public.list_messages($1) as r", [booking],
  );
  expect(renterThread).toMatchObject({ blocked: true, blockedByViewer: false, messages: [{ id: message.id }] });
  await t.fails("select public.send_message($1, 'After block')", /blocked_pair/, [booking]);
  await t.as("authenticated", OWNER);
  await t.fails("select public.send_message($1, 'After block')", /blocked_pair/, [booking]);
});

it("hides blocked owners' listings and requests only from the blocker and supports unblocking", async () => {
  await t.as("authenticated", RENTER);
  const request = await t.one<{ id: string }>(
    "select public.create_item_request('Need a tent', null, null, '68102') as r",
  );
  await t.as("authenticated", OWNER);
  const visible = await t.one<{ items: { id: string }[] }>("select public.list_item_requests('nearby') as r");
  expect(visible.items.map((row) => row.id)).toContain(request.id);
  await t.one("select public.block_user($1) as r", [RENTER]);
  const hidden = await t.one<{ items: unknown[] }>("select public.list_item_requests('nearby') as r");
  expect(hidden.items).toHaveLength(0);

  await t.as("authenticated", RENTER);
  await t.one("select public.block_user($1) as r", [OWNER]);
  const rows = await t.db.query<{ id: string }>(
    "select id from public.search_listings(center_lat => 41.2565, center_lng => -95.9345)",
  );
  expect(rows.rows.map((row) => row.id)).not.toContain(LISTING);
  const profile = await t.one<{ emailVerified: boolean; liveListings: unknown[] }>(
    "select public.public_profile($1) as r",
    [OWNER],
  );
  expect(profile.emailVerified).toBe(true);
  expect(profile.liveListings).toHaveLength(0);
  expect(await t.one<unknown[]>("select public.my_blocked_users() as r")).toMatchObject([{ id: OWNER }]);

  await t.one("select public.unblock_user($1) as r", [OWNER]);
  const restored = await t.one<{ liveListings: unknown[] }>("select public.public_profile($1) as r", [OWNER]);
  expect(restored.liveListings).toHaveLength(1);
  expect(await t.one<unknown[]>("select public.my_blocked_users() as r")).toHaveLength(0);
});

it("validates block targets and refuses unauthenticated block actions", async () => {
  await t.as("authenticated", RENTER);
  await t.fails("select public.block_user($1)", /invalid_request/, [RENTER]);
  await t.fails("select public.block_user('50000000-0000-4000-8000-000000000001')", /profile_not_found/);
  await t.as("anon");
  await t.fails("select public.block_user($1)", /permission denied/, [OWNER]);
  await t.fails("select public.my_blocked_users()", /permission denied/);
  await t.fails("select * from public.user_blocks", /permission denied/);
  await t.fails("select * from public.user_reports", /permission denied/);
});

it("routes person, listing, and message reports into the Safety support queue", async () => {
  await t.as("authenticated", RENTER);
  await t.one(
    "select public.report_user('person', $1, 'harassment', 'Repeated unwanted contact') as r",
    [OTHER],
  );
  await t.one(
    "select public.report_user('person', $1, 'harassment', 'Repeated unwanted contact') as r",
    [OTHER],
  );
  await t.one(
    "select public.report_user('listing', $1, 'unsafe_or_banned_item') as r",
    [LISTING],
  );
  await t.fails("select public.report_user('person', $1, 'harassment')", /invalid_request/, [RENTER]);
  await t.fails("select public.report_user('person', $1, 'made_up_reason')", /invalid_request/, [OTHER]);
  await t.fails("select public.report_user('person', $1, 'other', $2)", /invalid_request/, [OWNER, "x".repeat(1001)]);

  const booking = await book(t);
  await confirm(t, booking);
  await t.as("authenticated", RENTER);
  const message = await t.one<{ id: number }>(
    "select public.send_message($1, 'This message is abusive') as r",
    [booking],
  );
  await t.as("authenticated", OWNER);
  await t.one("select public.report_message($1, 'Abusive language')", [message.id]);

  await t.as("superuser");
  const reports = (await t.db.query<{ target_type: string; details: string | null }>(
    "select target_type, details from public.user_reports order by target_type, target_id",
  )).rows;
  expect(reports).toEqual([
    { target_type: "listing", details: null },
    { target_type: "message", details: "Abusive language" },
    { target_type: "person", details: "Repeated unwanted contact" },
  ]);
  const tickets = (await t.db.query<{ tags: string[]; topic: string }>(
    "select tags, topic from public.support_requests order by created_at",
  )).rows;
  expect(tickets).toHaveLength(3);
  expect(tickets.every((ticket) => ticket.topic === "Safety report" && ticket.tags.includes("Safety"))).toBe(true);
  expect(await t.one<number>("select count(*)::int as r from public.message_reports")).toBe(1);
});

it("rejects reports without a valid target or authenticated reporter", async () => {
  await t.as("authenticated", OWNER);
  await t.fails("select public.report_user('listing', $1, 'unsafe_or_banned_item')", /listing_not_found/, [LISTING]);
  await t.fails("select public.report_user('person', 'not-a-uuid', 'harassment')", /invalid_request/);
  await t.as("anon");
  await t.fails("select public.report_user('person', $1, 'harassment')", /permission denied/, [OTHER]);
});
