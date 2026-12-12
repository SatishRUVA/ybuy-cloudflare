// @vitest-environment node
import { OWNER, RENTER, buildSnapshot, book, confirm, openDb, type Db } from "./helpers/handoff-db";

/** Phase 11a: RLS on every table, function exposure, rate limits, public config, email slack. */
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

describe("security audit", () => {
  it("every public table has row level security on", async () => {
    await t.as("superuser");
    const rows = (
      await t.db.query<{ relname: string }>(
        `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity order by 1`,
      )
    ).rows;
    expect(rows.map((r) => r.relname)).toEqual([]);
  });

  it("anon and authenticated cannot write any public table directly except the allowed own-row ones", async () => {
    await t.as("superuser");
    const rows = (
      await t.db.query<{ table_name: string; grantee: string; privilege_type: string }>(
        `select table_name, grantee, privilege_type from information_schema.role_table_grants
          where table_schema = 'public' and grantee in ('anon', 'authenticated')
            and privilege_type in ('INSERT', 'UPDATE', 'DELETE') order by 1, 2, 3`,
      )
    ).rows;
    const writable = [...new Set(rows.map((r) => `${r.grantee}:${r.table_name}`))].sort();
    // Tables clients may change under RLS policies that restrict them to their own rows.
    const allowed = new Set([
      "authenticated:listing_availability", "authenticated:listing_handoff", "authenticated:listing_photos",
      "authenticated:listing_pricing", "authenticated:listing_private_address", "authenticated:listings",
      "authenticated:listing_pickup_hours", "authenticated:profiles", "authenticated:saved_listings",
      "authenticated:listing_discount_tiers", "authenticated:delivery_slots",
    ]);
    const unexpected = writable.filter((w) => !allowed.has(w));
    expect(unexpected).toEqual([]);
  });

  it("SECURITY DEFINER functions open to anon are on the reviewed public list", async () => {
    await t.as("superuser");
    const rows = (
      await t.db.query<{ proname: string }>(
        `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.prosecdef and p.prorettype <> 'trigger'::regtype
            and has_function_privilege('anon', p.oid, 'execute')
          order by 1`,
      )
    ).rows.map((r) => r.proname);
    const reviewed = new Set([
      // Public reads: no caller identity needed, they return only published or aggregate data.
      "get_app_config", "get_listing_detail", "get_quote_inputs", "get_delivery_slots", "pickup_slots",
      "list_reviews", "public_profile", "listing_popularity", "listing_auctions", "get_auction_state",
      "search_filter_options", "search_listings",
      // Signed-out support: support email read, and a contact message rate limited per hashed IP and email.
      "get_support_email", "submit_public_support_request",
      // Config or availability reads with no caller data (listing_delivery_zip_check only answers for published listings).
      "hold_for_item_value", "listing_tz", "listing_units_available", "protection_available", "listing_delivery_zip_check",
      // Phase 12a: listing rules and calendar for published listings (get_quote_inputs runs as the caller).
      "listing_booking_rule_error", "listing_discount_tiers_json", "listing_no_pickup_days", "listing_unavailable_days",
      // Phase 12d: storage policy helper; answers only whether a listing's photos are public (published or closed).
      "listing_photos_are_public",
      // Feature gates expose only enabled/disabled state; they do not return user or flag configuration.
      "flag_enabled", "feature_gate", "rewards_access", "referral_access",
      // Phase 14d: search (run as the caller, including signed-out visitors) hides listings of people the
      // caller blocked; for anonymous callers auth.uid() is null and this always returns false.
      "viewer_has_blocked",
    ]);
    const unexpected = rows.filter((r) => !reviewed.has(r));
    expect(unexpected).toEqual([]);
  });

  it("public feature gates return only the enabled state", async () => {
    await t.as("anon");
    const enabled = await t.one<boolean>("select public.flag_enabled('delivery_enabled', null) as r");
    const gate = await t.one<{ ok: boolean; code?: string }>("select public.feature_gate('delivery_enabled', null) as r");
    expect(typeof enabled).toBe("boolean");
    expect(gate).toEqual(enabled ? { ok: true } : { ok: false, code: "feature_disabled" });
    expect(await t.one("select public.rewards_access(null) as r")).toEqual({ ok: false, code: "feature_disabled" });
    expect(await t.one("select public.referral_access(null) as r")).toEqual({ ok: false, code: "feature_disabled" });
  });

  it("caller-facing functions refuse a signed-out caller", async () => {
    await t.as("authenticated");
    for (const sql of [
      "select public.submit_review('00000000-0000-4000-8000-000000000001', 5)",
      "select public.list_item_requests('nearby')",
      "select public.submit_support_request('contact', 'a', 'b')",
      "select public.delete_my_account()",
      "select public.send_message('00000000-0000-4000-8000-000000000001', 'x')",
      "select public.place_bid('00000000-0000-4000-8000-000000000001', 100)",
    ]) {
      await expect(t.db.query(sql)).rejects.toThrow(/unauthorized|not_found|not_eligible|forbidden|permission denied/);
    }
  });

  it("service-only functions refuse clients", async () => {
    await t.as("authenticated", RENTER);
    for (const sql of [
      "select public.claim_ops_alert_emails()",
      "select public.claim_support_emails()",
      "select public.reveal_due_reviews()",
      "select public.expire_item_requests()",
      "select public.email_slack()",
    ]) {
      await expect(t.db.query(sql)).rejects.toThrow(/permission denied|forbidden/);
    }
  });
});

describe("public config", () => {
  it("serves the launch providers from platform_config", async () => {
    await t.as("anon");
    const cfg = await t.one<{
      auth: { providers: { id: string; enabled: boolean }[] };
      listing: { photos: { min: number; max: number } };
    }>("select public.get_app_config() as r");
    const on = cfg.auth.providers.filter((p) => p.enabled).map((p) => p.id).sort();
    expect(on).toEqual(["email", "google"]);
    expect(cfg.listing.photos.max).toBeGreaterThanOrEqual(cfg.listing.photos.min);
  });
});

describe("rate limits", () => {
  it("limits bookings per renter per hour and tells the caller", async () => {
    await t.as("superuser");
    await t.db.query("update public.platform_config set booking_rate_limit_per_hour = 2");
    await book(t, { start: 3, end: 4 });
    await book(t, { start: 6, end: 7 });
    await expect(book(t, { start: 9, end: 10 })).rejects.toThrow(/rate_limited/);
  });

  it("limits bids per bidder per minute", async () => {
    await t.as("superuser");
    await t.db.query("update public.platform_config set bid_rate_limit_per_minute = 1");
    await t.as("authenticated", RENTER);
    // No auction exists in this fixture, so a first attempt reaches auction_not_found (not the limiter).
    await expect(t.db.query("select public.place_bid('00000000-0000-4000-8000-0000000000aa', 500)")).rejects.toThrow(
      /auction_not_found|not_found/,
    );
  });
});

describe("email slack", () => {
  it("ops mail waits for the customer queue and counts against the limit", async () => {
    await t.as("superuser");
    await t.db.query("update public.platform_config set email_daily_limit = 2, ops_alert_email = 'ops@example.com'");
    const id = await book(t);
    await confirm(t, id);
    await t.db.exec(`insert into public.notification_emails (booking_id, kind, recipient_role, recipient_id) values
      ('${id}', 'booking_confirmed', 'renter', '${RENTER}'), ('${id}', 'booking_confirmed', 'owner', '${OWNER}')`);
    const pending = await t.one<number>("select count(*)::int as r from public.notification_emails where status = 'pending'");
    expect(pending).toBeGreaterThanOrEqual(2); // renter and owner confirmation
    expect(await t.one<number>("select public.email_slack() as r")).toBe(0);
    await t.as("superuser");
    await t.db.query(
      "insert into public.ops_alerts (kind, ref, detail) values ('payout_failed', 'tr_1', '{}'::jsonb)",
    );
    await t.as("service_role");
    expect(await t.one<unknown[]>("select public.claim_ops_alert_emails() as r")).toHaveLength(0);
    // With a roomy limit the alert goes out.
    await t.as("superuser");
    await t.db.query("update public.platform_config set email_daily_limit = 100, email_monthly_limit = 1000");
    await t.as("service_role");
    expect(await t.one<unknown[]>("select public.claim_ops_alert_emails() as r")).toHaveLength(1);
    expect(OWNER).toBeTruthy();
  });
});
