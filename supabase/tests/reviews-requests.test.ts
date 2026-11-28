// @vitest-environment node
import { LISTING, OTHER, OWNER, RENTER, book, buildSnapshot, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 10a: reviews (reveal together), ratings, Popular, wishlist cards, item requests. */
let snapshot: File | Blob;
let t: Db;
beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.exec(`
    insert into public.zip_centroids (zip, lat, lng) values ('68102', 41.2565, -95.9345), ('68103', 41.26, -95.94), ('10001', 40.75, -73.99);
    update public.profiles set first_name = 'Olive', last_name = 'Owner', postal_code = '68102', onboarding_completed_at = now() where id = '${OWNER}';
    update public.profiles set first_name = 'Rita', last_name = 'Renter', postal_code = '68103', onboarding_completed_at = now() where id = '${RENTER}';
    update public.profiles set first_name = 'Otto', postal_code = '10001', onboarding_completed_at = now() where id = '${OTHER}';
  `);
});
afterEach(async () => {
  await t.db.close();
});

async function completed(daysAgo = 1) {
  const id = await book(t);
  await confirm(t, id);
  await t.as("superuser");
  await t.db.query("alter table public.bookings disable trigger user");
  await t.db.query(
    `update public.bookings set status = 'completed', completed_at = now() - make_interval(days => $2) where id = $1`,
    [id, daysAgo],
  );
  await t.db.query("alter table public.bookings enable trigger user");
  return id;
}
const review = async (who: string, id: string, rating: number, body: string | null = null) => {
  await t.as("authenticated", who);
  return t.one<{ mine: { rating: number }; theirs: unknown; otherSubmitted: boolean }>(
    "select public.submit_review($1, $2, $3) as r",
    [id, rating, body],
  );
};

describe("reviews", () => {
  it("hides the first review until the other side writes theirs, then reveals both", async () => {
    const id = await completed();
    const first = await review(RENTER, id, 5, "Great tent");
    expect(first).toMatchObject({ mine: { rating: 5 }, theirs: null, otherSubmitted: false });
    await t.as("anon");
    expect((await t.db.query("select * from public.reviews")).rows).toHaveLength(0);
    const second = await review(OWNER, id, 4);
    expect(second.theirs).toMatchObject({ rating: 5, body: "Great tent" });
    await t.as("anon");
    expect((await t.db.query("select * from public.reviews")).rows).toHaveLength(2);
    const list = await t.one<{ average: string; count: number; items: { authorName: string }[]; ownerId: string }>(
      "select public.list_reviews('listing', $1) as r",
      [LISTING],
    );
    expect(list).toMatchObject({ average: 5, count: 1, ownerId: OWNER });
    expect(list.items[0]!.authorName).toBe("Rita R.");
    const renter = await t.one<{ average: number }>("select public.list_reviews('renter', $1) as r", [RENTER]);
    expect(renter.average).toBe(4);
    await t.as("authenticated", OWNER);
    const n = await t.one<{ n: number }>("select count(*)::int as r from public.notifications where type = 'review_revealed'");
    expect(n).toBe(1);
  });

  it("rules: parties only, completed only, once, 1-5, within the window", async () => {
    const id = await completed();
    await t.as("authenticated", OTHER);
    await t.fails("select public.submit_review($1, 5)", /booking_not_found/, [id]);
    await t.as("authenticated", RENTER);
    await t.fails("select public.submit_review($1, 6)", /invalid_review/, [id]);
    await t.fails("select public.submit_review($1, 0)", /invalid_review/, [id]);
    await review(RENTER, id, 3);
    await t.fails("select public.submit_review($1, 4)", /review_exists/, [id]);
    await t.as("authenticated");
    await t.fails("select public.submit_review($1, 4)", /unauthorized/, [id]);
    const open = await book(t, { start: 8, end: 9 });
    await t.as("authenticated", RENTER);
    await t.fails("select public.submit_review($1, 4)", /review_not_open/, [open]);
    const old = await completed(15);
    await t.as("authenticated", RENTER);
    await t.fails("select public.submit_review($1, 4)", /review_window_closed/, [old]);
  });

  it("cron reveals a lone review once the window closes", async () => {
    const id = await completed();
    await review(RENTER, id, 2, "Late");
    await t.as("superuser");
    await t.db.query("update public.bookings set completed_at = now() - interval '15 days' where id = $1", [id]);
    await t.as("service_role");
    expect(await t.one<number>("select public.reveal_due_reviews() as r")).toBe(1);
    await t.as("anon");
    expect((await t.db.query("select * from public.reviews")).rows).toHaveLength(1);
    await t.as("authenticated", RENTER);
    await t.fails("select public.reveal_due_reviews()", /permission denied/);
  });
});

describe("popular and wishlist", () => {
  it("ranks by bookings, saves and rating, and returns ratings in search", async () => {
    await t.as("superuser");
    await t.db.exec(`
      insert into public.listings (id, owner_id, title, status, approx_area, timezone, item_value_cents)
        values ('40000000-0000-4000-8000-000000000002', '${OWNER}', 'Ladder', 'published', 'Dundee', 'UTC', 20000);
      insert into public.listing_private_address (listing_id, street_address, city, region, postal_code, lat, lng)
        select id, '1 Main St', 'Omaha', 'NE', '68102', 41.2565, -95.9345 from public.listings;
      insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ('40000000-0000-4000-8000-000000000002', 300, 1);
      insert into public.listing_handoff (listing_id, pickup_area) values ('40000000-0000-4000-8000-000000000002', 'Near the park');
      insert into public.saved_listings (user_id, listing_id) values ('${RENTER}', '40000000-0000-4000-8000-000000000002'), ('${OTHER}', '40000000-0000-4000-8000-000000000002');
    `);
    const id = await completed();
    await review(RENTER, id, 5);
    await review(OWNER, id, 5);
    await t.as("anon");
    const rows = (
      await t.db.query<{ id: string; rating_avg: string | null; rating_count: number }>(
        "select id, rating_avg, rating_count from public.search_listings(center_lat => 41.2565, center_lng => -95.9345, sort_by => 'popular')",
      )
    ).rows;
    // Tent: 1 booking (3) + rating 5*ln2 (2*3.47=6.9) = ~9.9 beats Ladder: 2 saves = 2.
    expect(rows[0]!.id).toBe(LISTING);
    expect(Number(rows[0]!.rating_avg)).toBe(5);
    expect(rows[0]!.rating_count).toBe(1);
    await t.as("authenticated", RENTER);
    const cards = (await t.db.query<{ id: string }>("select id from public.saved_listing_cards()")).rows;
    expect(cards.map((c) => c.id)).toEqual(["40000000-0000-4000-8000-000000000002"]);
  });
});

describe("item requests", () => {
  const post = async (who: string, title = "Carpet cleaner", zip: string | null = null) => {
    await t.as("authenticated", who);
    return t.one<{ id: string }>("select public.create_item_request($1, 'Need it Saturday', null, $2) as r", [title, zip]);
  };

  it("posts, lists nearby to others only, replies with an own listing, notifies, closes", async () => {
    const req = await post(RENTER);
    await t.as("authenticated", OWNER);
    const near = await t.one<{ items: { id: string; requesterName: string; replied: boolean }[] }>(
      "select public.list_item_requests('nearby') as r",
    );
    expect(near.items).toMatchObject([{ id: req.id, requesterName: "Rita", replied: false }]);
    // Far away viewers and the requester see nothing.
    await t.as("authenticated", OTHER);
    expect((await t.one<{ items: unknown[] }>("select public.list_item_requests('nearby') as r")).items).toHaveLength(0);
    await t.as("authenticated", RENTER);
    expect((await t.one<{ items: unknown[] }>("select public.list_item_requests('nearby') as r")).items).toHaveLength(0);

    await t.as("authenticated", OWNER);
    await t.one("select public.reply_to_item_request($1, $2, 'Call 555-123-4567 or use mine') as r", [req.id, LISTING]);
    await t.fails("select public.reply_to_item_request($1, $2)", /already_replied/, [req.id, LISTING]);
    await t.as("authenticated", RENTER);
    const mine = await t.one<{ items: { replies: { listingTitle: string; message: string }[] }[] }>(
      "select public.list_item_requests('mine') as r",
    );
    expect(mine.items[0]!.replies[0]!.listingTitle).toBe("Party tent");
    expect(mine.items[0]!.replies[0]!.message).not.toMatch(/555-123-4567/);
    expect(await t.one<number>("select count(*)::int as r from public.notifications where type = 'request_reply'")).toBe(1);
    await t.one("select public.close_item_request($1) as r", [req.id]);
    await t.as("authenticated", OWNER);
    await t.fails("select public.reply_to_item_request($1, $2)", /request_closed/, [req.id, LISTING]);
  });

  it("refuses replies from non-owners, own requests, limits and unknown ZIPs", async () => {
    const req = await post(RENTER);
    await t.as("authenticated", OTHER);
    await t.fails("select public.reply_to_item_request($1, $2)", /listing_not_found/, [req.id, LISTING]);
    await t.as("authenticated", RENTER);
    await t.fails("select public.reply_to_item_request($1, $2)", /own_request/, [req.id, LISTING]);
    await t.fails("select public.create_item_request('Tent', null, null, '00000')", /unknown_zip/);
    await t.fails("select public.create_item_request('x')", /invalid_request/);
    await t.as("superuser");
    await t.db.query("update public.platform_config set request_max_open = 2");
    await post(RENTER, "Second");
    await t.as("authenticated", RENTER);
    await t.fails("select public.create_item_request('Third thing')", /too_many_requests/);
    await t.as("authenticated");
    await t.fails("select public.create_item_request('Third thing')", /unauthorized/);
  });

  it("expires open requests and hides them", async () => {
    const req = await post(RENTER);
    await t.as("superuser");
    await t.db.query("update public.item_requests set expires_at = now() - interval '1 minute' where id = $1", [req.id]);
    await t.as("authenticated", OWNER);
    expect((await t.one<{ items: unknown[] }>("select public.list_item_requests('nearby') as r")).items).toHaveLength(0);
    await t.as("service_role");
    expect(await t.one<number>("select public.expire_item_requests() as r")).toBe(1);
  });

  it("RLS: anon sees no requests or unrevealed reviews", async () => {
    await post(RENTER);
    await t.as("anon");
    await t.fails("select * from public.item_requests", /permission denied/);
  });
});
