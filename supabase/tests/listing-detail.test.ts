// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AppConfigSchema } from "@/lib/api/schemas/config";
import { ListingDetailSchema } from "@/lib/listing/detail";
import { QuoteInputsSchema } from "@/lib/quote/schema";

/** get_listing_detail, get_quote_inputs and public_owner_profiles on the real migrations (PGlite). */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
const LONER = "00000000-0000-4000-8000-00000000000b";
const PUB = "30000000-0000-4000-8000-000000000001";
const SIB = "30000000-0000-4000-8000-000000000002";
const DRAFT = "30000000-0000-4000-8000-000000000003";
let db: PGlite;
let snapshot: File | Blob;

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
      ('${OWNER}', 'owner@example.com', now()), ('${LONER}', 'loner@example.com', now());
    update public.profiles set first_name = 'Maya', last_name = 'Lopez', city = 'Omaha',
      postal_code = '68132' where id = '${OWNER}';
    update public.profiles set first_name = 'Nobody', last_name = 'Here' where id = '${LONER}';
    update public.categories set id = '10000000-0000-4000-8000-000000000001' where slug = 'tools';
  `);
  for (const [id, title, status, owner] of [
    [PUB, "Cordless drill", "published", OWNER],
    [SIB, "Tile saw", "published", OWNER],
    [DRAFT, "Secret drill", "draft", LONER],
  ] as const) {
    await db.query(
      `insert into public.listings (id, owner_id, category_id, title, status, approx_area)
       values ($1, $2, '10000000-0000-4000-8000-000000000001', $3, $4, 'Dundee')`,
      [id, owner, title, status],
    );
    await db.query(
      `insert into public.listing_private_address (listing_id, street_address, city, region, postal_code, lat, lng)
       values ($1, '742 Evergreen Terrace', 'Omaha', 'NE', '68132', 41.2591, -95.9781)`,
      [id],
    );
    await db.query(
      "insert into public.listing_pricing (listing_id, daily_rate_cents, quantity) values ($1, 500, 3)",
      [id],
    );
    await db.query(
      `insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled, trip_fee_cents, delivery_radius_miles)
       values ($1, 'Near Memorial Park', true, 1500, 10)`,
      [id],
    );
    await db.query(
      "insert into public.listing_photos (listing_id, storage_path, position) values ($1, $2, 0)",
      [id, `${id}/a`],
    );
  }
  await db.query("update public.listings set item_value_cents = 20000 where id = $1", [PUB]);
  await db.exec(`
    update public.listing_pricing set weekly_discount_bps = 1000, monthly_discount_bps = 2500
     where listing_id = '${PUB}';
    insert into public.listing_availability (listing_id, starts_on, ends_on, kind) values
      ('${PUB}', '2099-03-10', '2099-03-12', 'blocked'),
      ('${PUB}', '2099-04-01', '2099-04-30', 'available');
    reset role; select set_config('request.jwt.claims', '{"role":"anon"}', false); set role anon;
  `);
});

afterEach(async () => {
  await db.close();
});

const one = async (sql: string, params: unknown[]) =>
  (await db.query<{ data: unknown }>(sql, params)).rows[0]?.data;
const quoteInputs = (id: string, from: string, to: string) =>
  one("select public.get_quote_inputs($1, $2::date, $3::date) as data", [id, from, to]);

describe("get_app_config", () => {
  it("returns the full app schema, environment, flags and AI draft feature", async () => {
    const config = AppConfigSchema.parse(await one("select public.get_app_config() as data", []));
    expect(config.environment).toBe("production");
    expect(config.featureFlags).toHaveProperty("ai_listing_draft");
    expect(config.features).toHaveProperty("aiListingDraft");
  });
});

describe("get_quote_inputs", () => {
  it("returns the facts and config the engine needs, tiers ordered", async () => {
    const data = QuoteInputsSchema.parse(await quoteInputs(PUB, "2099-03-01", "2099-03-02"));
    expect(data).toMatchObject({
      dailyRateCents: 500,
      totalUnits: 3,
      unitsAvailable: 3,
      deliveryEnabled: true,
      tripFeeCents: 1500,
      blockedRanges: [],
      // Phase 12a: weekly and monthly discounts in the tier shape.
      discountTiers: [
        { minDays: 7, percentOffBps: 1000 },
        { minDays: 30, percentOffBps: 2500 },
      ],
    });
  });

  it("reports blocked ranges that share a rental day, ignoring 'available' ranges", async () => {
    // Rental days run from pickup up to (not including) return; blocked ranges are inclusive.
    const touching = QuoteInputsSchema.parse(await quoteInputs(PUB, "2099-03-12", "2099-03-14"));
    expect(touching.blockedRanges).toEqual([{ startsOn: "2099-03-10", endsOn: "2099-03-12" }]);
    const overlapping = QuoteInputsSchema.parse(await quoteInputs(PUB, "2099-03-09", "2099-03-11"));
    expect(overlapping.blockedRanges).toHaveLength(1);
    const sameDay = QuoteInputsSchema.parse(await quoteInputs(PUB, "2099-03-10", "2099-03-10"));
    expect(sameDay.blockedRanges).toHaveLength(1);
    const returnOnBlockStart = QuoteInputsSchema.parse(
      await quoteInputs(PUB, "2099-03-08", "2099-03-10"),
    );
    expect(returnOnBlockStart.blockedRanges).toEqual([]);
    const after = QuoteInputsSchema.parse(await quoteInputs(PUB, "2099-03-13", "2099-04-05"));
    expect(after.blockedRanges).toEqual([]);
  });

  it("returns the launch config values", async () => {
    const data = QuoteInputsSchema.parse(await quoteInputs(PUB, "2099-03-01", "2099-03-02"));
    expect(data.config).toEqual({
      serviceFeeBps: 1000,
      taxRateBps: 700,
      taxBase: "rental_and_service_fee",
      taxIncludesProtection: false,
      taxIncludesInstallation: false,
      holdAmountCents: await one("select public.hold_for_item_value($1) as data", [20000]),
      maxRentalDays: 30,
      maxDeliveryFeeCents: 2500,
      protectionRateBps: 1000,
      protectionCoverageCents: 15000,
      bookingHoldMinutes: 35,
      cancelFullRefundHours: 48,
      holdLeadHours: 24,
      serviceFeeMinCents: 150,
      protectionOffered: true,
      protectionPricingMode: "rental_bps",
      protectionItemValueBps: 300,
      protectionMinCents: 500,
      damageWaiverDeductibleCents: 5000,
    });
    const { rows } = await db.query(
      "select min_listing_photos, max_listing_photos, max_photo_bytes, min_photo_edge_px, max_delivery_fee_cents from public.platform_config",
    );
    expect(rows[0]).toEqual({
      min_listing_photos: 1,
      max_listing_photos: 4,
      max_photo_bytes: 3145728,
      min_photo_edge_px: 320,
      max_delivery_fee_cents: 2500,
    });
    await db.exec("reset role");
    const bucket = await db.query(
      "select file_size_limit from storage.buckets where id = 'listing-photos'",
    );
    expect(bucket.rows[0]).toEqual({ file_size_limit: 3145728 });
  });

  it("is null for drafts and unknown listings", async () => {
    expect(await quoteInputs(DRAFT, "2099-03-01", "2099-03-02")).toBeNull();
    expect(
      await quoteInputs("30000000-0000-4000-8000-0000000000ff", "2099-03-01", "2099-03-02"),
    ).toBeNull();
  });
});

describe("get_listing_detail", () => {
  it("returns a parsable public detail with owner card and similar listings, no address", async () => {
    const raw = await one("select public.get_listing_detail($1) as data", [PUB]);
    const detail = ListingDetailSchema.parse(raw);
    expect(detail).toMatchObject({
      title: "Cordless drill",
      area: "Dundee",
      lat: 41.26,
      lng: -95.98,
      category: { slug: "tools", name: "Tools" },
      owner: { firstName: "Maya", lastInitial: "L", city: "Omaha" },
      handoff: { pickupArea: "Near Memorial Park" },
      photos: [{ path: `${PUB}/a` }],
    });
    expect(detail.similar.map((s) => s.title)).toEqual(["Tile saw"]);
    expect(JSON.stringify(raw)).not.toMatch(/Evergreen|68132|Lopez|owner@example/);
  });

  it("is null for drafts", async () => {
    expect(await one("select public.get_listing_detail($1) as data", [DRAFT])).toBeNull();
  });

  it("caps the gallery at platform_config.max_listing_photos", async () => {
    // Seeded with 1 photo; add two more as superuser, lower the cap, then read as anon.
    await db.exec(`
      reset role;
      update public.platform_config set max_listing_photos = 4;
      insert into public.listing_photos (listing_id, storage_path, position) values
        ('${PUB}', '${PUB}/b', 1), ('${PUB}', '${PUB}/c', 2);
      update public.platform_config set max_listing_photos = 2;
      select set_config('request.jwt.claims', '{"role":"anon"}', false); set role anon;
    `);
    const detail = ListingDetailSchema.parse(
      await one("select public.get_listing_detail($1) as data", [PUB]),
    );
    expect(detail.photos.map((p) => p.path)).toEqual([`${PUB}/a`, `${PUB}/b`]);
  });
});

describe("public_owner_profiles", () => {
  it("exposes only owners with a published listing, and only card fields", async () => {
    const { rows, fields } = await db.query("select * from public.public_owner_profiles");
    expect(rows).toHaveLength(1);
    expect(fields.map((f) => f.name).sort()).toEqual(
      ["avatar_path", "city", "first_name", "id", "last_initial", "member_since"].sort(),
    );
  });

  it("does not open profiles itself to anon", async () => {
    await expect(db.query("select * from public.profiles")).rejects.toThrow(/permission/);
  });
});
