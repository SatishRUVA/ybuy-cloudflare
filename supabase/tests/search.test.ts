// @vitest-environment node
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { SearchFilters } from "@/lib/search/filters";
import { getSearchOptions, searchListings, type RpcClient } from "@/lib/search/service";

/**
 * Search endpoint tests: the real SQL (search_listings / search_filter_options) on PGlite, driven
 * through the same service the /api/search route uses. PostGIS is replaced by the shim's haversine
 * stand-in, so distances here are spherical (PostGIS is spheroidal; differences are under 1%).
 */
const root = join(__dirname, "..");
const OWNER = "00000000-0000-4000-8000-00000000000a";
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

/** Adapts PGlite to the Supabase `rpc` shape, using named-argument notation. */
function client(): RpcClient {
  return {
    async rpc(fn, args = {}) {
      const names = Object.keys(args);
      const call = `public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`;
      try {
        const { rows } = await db.query<Record<string, unknown>>(
          fn === "search_listings" ? `select * from ${call}` : `select ${call} as data`,
          names.map((n) => args[n]),
        );
        // PostgREST sends dates as YYYY-MM-DD strings; PGlite hands back Date objects.
        const asJson = rows.map((r) =>
          Object.fromEntries(
            Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v]),
          ),
        );
        return { data: fn === "search_listings" ? asJson : rows[0]?.data, error: null };
      } catch (e) {
        return { data: null, error: { message: String(e) } };
      }
    },
  };
}

type Spec = {
  key: string;
  title: string;
  description?: string;
  rate: number;
  lat: number;
  lng: number;
  cat: string;
  delivery?: boolean;
  bidding?: boolean;
  daysOld: number;
  status?: string;
};
const SPECS: Spec[] = [
  {
    key: "1",
    title: "Cordless drill",
    description: "power tool for drilling holes",
    rate: 15,
    lat: 41.259,
    lng: -95.978,
    cat: "tools",
    daysOld: 5,
  },
  {
    key: "2",
    title: "Pressure washer",
    description: "cleans decks and siding",
    rate: 40,
    lat: 41.3,
    lng: -95.95,
    cat: "tools",
    delivery: true,
    bidding: true,
    daysOld: 3,
  },
  {
    key: "3",
    title: "Camping tent",
    description: "sleeps four",
    rate: 20,
    lat: 41.29,
    lng: -96.24,
    cat: "outdoors",
    daysOld: 1,
  },
  {
    key: "4",
    title: "Two person kayak",
    description: "great for lakes",
    rate: 45,
    lat: 41.154,
    lng: -95.9145,
    cat: "outdoors",
    delivery: true,
    bidding: true,
    daysOld: 10,
  },
  {
    key: "5",
    title: "Drill press",
    description: "bench model",
    rate: 60,
    lat: 40.8136,
    lng: -96.7026,
    cat: "tools",
    daysOld: 2,
  },
  {
    key: "6",
    title: "Secret drill",
    description: "unpublished",
    rate: 5,
    lat: 41.26,
    lng: -95.93,
    cat: "tools",
    daysOld: 1,
    status: "draft",
  },
];
const ids = Object.fromEntries(
  SPECS.map((s, i) => [s.key, `30000000-0000-4000-8000-00000000000${i + 1}`]),
);

const search = async (f: SearchFilters = {}) => searchListings(client(), f);
const titles = async (f: SearchFilters = {}) => (await search(f)).results.map((r) => r.title);

beforeEach(async () => {
  db = new PGlite({ loadDataDir: snapshot });
  await db.exec(`
    insert into auth.users (id, email, email_confirmed_at) values ('${OWNER}', 'a@example.com', now());
    update public.categories set id = '10000000-0000-4000-8000-000000000001' where slug = 'tools';
    update public.categories set id = '10000000-0000-4000-8000-000000000002' where slug = 'outdoors';
    insert into public.categories (slug, name, is_active) values ('retired', 'Retired', false);
  `);
  for (const s of SPECS) {
    const lid = ids[s.key];
    await db.query(
      `insert into public.listings (id, owner_id, category_id, title, description, status, bidding_enabled, approx_area, created_at)
       values ($1, $2, (select id from public.categories where slug = $3), $4, $5, $6, $7, 'Somewhere', now() - ($8 || ' days')::interval)`,
      [
        lid,
        OWNER,
        s.cat,
        s.title,
        s.description ?? "",
        s.status ?? "published",
        s.bidding ?? false,
        String(s.daysOld),
      ],
    );
    await db.query(
      `insert into public.listing_private_address (listing_id, street_address, city, region, postal_code, lat, lng)
       values ($1, '742 Evergreen Terrace', 'Omaha', 'NE', '68132', $2, $3)`,
      [lid, s.lat, s.lng],
    );
    await db.query(
      "insert into public.listing_pricing (listing_id, daily_rate_cents) values ($1, $2)",
      [lid, s.rate * 100],
    );
    await db.query(
      `insert into public.listing_handoff (listing_id, pickup_area, delivery_enabled, trip_fee_cents, delivery_radius_miles)
       values ($1, 'Near a park', $2, $3, $4)`,
      [lid, s.delivery ?? false, s.delivery ? 1500 : null, s.delivery ? 10 : null],
    );
    await db.query(
      "insert into public.listing_photos (listing_id, storage_path, position) values ($1, $2, 0)",
      [lid, `p/${s.key}`],
    );
  }
  await db.query(
    "insert into public.listing_availability (listing_id, starts_on, ends_on, kind) values ($1, '2027-03-10', '2027-03-12', 'blocked')",
    [ids["2"]],
  );
  await db.exec(
    "reset role; select set_config('request.jwt.claims', '{\"role\":\"anon\"}', false); set role anon;",
  );
});

afterEach(async () => {
  await db.close();
});

describe("search: base behaviour", () => {
  it("returns published listings inside the default radius, nearest first, never drafts", async () => {
    expect(await titles()).toEqual([
      "Cordless drill",
      "Pressure washer",
      "Two person kayak",
      "Camping tent",
    ]);
  });

  it("reports the total and a rounded-location distance", async () => {
    const r = await search();
    expect(r.total).toBe(4);
    expect(r.results[0]?.distanceMeters).toBeGreaterThan(3000);
    expect(r.results[0]?.distanceMeters).toBeLessThan(4500);
    expect(r.results[0]).toMatchObject({
      photoPath: "p/1",
      categorySlug: "tools",
      deliveryEnabled: false,
    });
  });

  it("never exposes the exact address or precise coordinates", async () => {
    const json = JSON.stringify(await search({ dist: 100 }));
    expect(json).not.toMatch(/Evergreen|68132/);
    expect(json).not.toMatch(/41\.259\d|95\.978\d/);
    expect(json).toMatch(/"lat":41\.26/);
  });
});

describe("search: filters", () => {
  it("text: matches title and description with stemming, ranked above plain distance order", async () => {
    expect(await titles({ q: "drill", dist: 100 })).toEqual(["Cordless drill", "Drill press"]);
    expect(await titles({ q: "kayaking" })).toEqual(["Two person kayak"]);
    expect(await titles({ q: "siding" })).toEqual(["Pressure washer"]);
    expect(await titles({ q: "no such thing" })).toEqual([]);
  });

  it("text: never matches unpublished listings", async () => {
    expect(await titles({ q: "unpublished", dist: 100 })).toEqual([]);
  });

  it("distance: filters by radius around the default centre", async () => {
    expect(await titles({ dist: 5 })).toEqual(["Cordless drill", "Pressure washer"]);
    expect(await titles({ dist: 100 })).toContain("Drill press");
  });

  it("distance: filters around a custom centre", async () => {
    expect(await titles({ lat: 40.8136, lng: -96.7026, dist: 5 })).toEqual(["Drill press"]);
  });

  it("distance: radius is capped by the configured maximum", async () => {
    await db.exec(
      "reset role; update public.platform_config set search_max_radius_miles = 10; set role anon;",
    );
    expect(await titles({ dist: 100 })).not.toContain("Camping tent");
  });

  it("price: min and max are in dollars on the URL, cents in the database", async () => {
    expect(await titles({ min: 20, max: 40, sort: "price_asc" })).toEqual([
      "Camping tent",
      "Pressure washer",
    ]);
    expect(await titles({ max: 15 })).toEqual(["Cordless drill"]);
    expect(await titles({ min: 50, dist: 100 })).toEqual(["Drill press"]);
  });

  it("category", async () => {
    expect((await titles({ cat: "outdoors" })).sort()).toEqual([
      "Camping tent",
      "Two person kayak",
    ]);
    expect(await titles({ cat: "retired" })).toEqual([]);
  });

  it("delivery available", async () => {
    expect((await titles({ delivery: true })).sort()).toEqual([
      "Pressure washer",
      "Two person kayak",
    ]);
  });

  it("bidding only", async () => {
    expect((await titles({ bidding: true })).sort()).toEqual([
      "Pressure washer",
      "Two person kayak",
    ]);
    expect(await titles({ bidding: true, delivery: true, cat: "tools" })).toEqual([
      "Pressure washer",
    ]);
  });

  it("dates: hides listings with a blocked range on any rental day, keeps the rest", async () => {
    // Blocked 2027-03-10 → 03-12 (inclusive). Rental days: pickup up to, not including, return.
    expect(await titles({ from: "2027-03-11", to: "2027-03-14" })).not.toContain("Pressure washer");
    expect(await titles({ from: "2027-03-12", to: "2027-03-12" })).not.toContain("Pressure washer");
    expect(await titles({ from: "2027-03-09", to: "2027-03-11" })).not.toContain("Pressure washer");
    expect(await titles({ from: "2027-03-13", to: "2027-03-14" })).toContain("Pressure washer");
    expect(await titles({ from: "2027-03-01", to: "2027-03-09" })).toContain("Pressure washer");
    // Returned on the first blocked day: no conflict.
    expect(await titles({ from: "2027-03-08", to: "2027-03-10" })).toContain("Pressure washer");
    expect(await titles({ from: "2027-03-11", to: "2027-03-14" })).toContain("Cordless drill");
  });

  it("combines filters", async () => {
    expect(await titles({ cat: "tools", max: 40, dist: 5, delivery: true })).toEqual([
      "Pressure washer",
    ]);
  });
});

describe("search: sorting", () => {
  it("price ascending and descending", async () => {
    expect(await titles({ sort: "price_asc" })).toEqual([
      "Cordless drill",
      "Camping tent",
      "Pressure washer",
      "Two person kayak",
    ]);
    expect(await titles({ sort: "price_desc" })).toEqual([
      "Two person kayak",
      "Pressure washer",
      "Camping tent",
      "Cordless drill",
    ]);
  });

  it("distance (nearest first)", async () => {
    expect(await titles({ sort: "distance" })).toEqual([
      "Cordless drill",
      "Pressure washer",
      "Two person kayak",
      "Camping tent",
    ]);
  });

  it("top rated first, then rating count, with unrated listings after rated results", async () => {
    await db.exec("reset role;");
    await db.query(
      `insert into public.rating_stats (subject_kind, subject_id, avg_rating, review_count)
       values ('listing', $1, 5, 1), ('listing', $2, 5, 3)`,
      [ids["1"], ids["2"]],
    );
    await db.exec("set role anon;");
    const result = await search({ sort: "rating" });
    expect(result.results.map((item) => item.title)).toEqual([
      "Pressure washer",
      "Cordless drill",
      "Two person kayak",
      "Camping tent",
    ]);
    expect(result.results[0]).toMatchObject({ ratingAvg: 5, ratingCount: 3 });
  });

  it("newest first", async () => {
    expect(await titles({ sort: "newest" })).toEqual([
      "Camping tent",
      "Pressure washer",
      "Cordless drill",
      "Two person kayak",
    ]);
  });

  it("relevance puts the best text match first, then nearest", async () => {
    await db.exec(
      `reset role; update public.listings set description = 'drill drill drill' where title = 'Drill press'; set role anon;`,
    );
    expect(await titles({ q: "drill", dist: 100, sort: "relevance" })).toEqual([
      "Drill press",
      "Cordless drill",
    ]);
  });
});

describe("search: pagination", () => {
  beforeEach(async () => {
    await db.exec(
      "reset role; update public.platform_config set search_page_size = 3; set role anon;",
    );
  });

  it("pages through results with a stable total", async () => {
    const p1 = await search({ sort: "price_asc" });
    const p2 = await search({ sort: "price_asc", page: 2 });
    expect(p1.results.map((r) => r.title)).toEqual([
      "Cordless drill",
      "Camping tent",
      "Pressure washer",
    ]);
    expect(p2.results.map((r) => r.title)).toEqual(["Two person kayak"]);
    expect([p1.total, p2.total, p2.page]).toEqual([4, 4, 2]);
  });

  it("returns an empty page past the end", async () => {
    const p = await search({ page: 9 });
    expect(p.results).toEqual([]);
  });
});

describe("search: ZIP centre", () => {
  beforeEach(async () => {
    await db.exec(
      `reset role; insert into public.zip_centroids values ('68512', 40.7729, -96.6459), ('68132', 41.2589, -95.9784); set role anon;`,
    );
  });

  it("centres the search on the ZIP's centroid", async () => {
    expect(await titles({ zip: "68512", dist: 25 })).toEqual(["Drill press"]);
    expect(await titles({ zip: "68132", dist: 5 })).toEqual(["Cordless drill", "Pressure washer"]);
  });

  it("returns nothing for a ZIP that isn't loaded", async () => {
    expect(await titles({ zip: "00000" })).toEqual([]);
  });

  it("lets an explicit location win over the ZIP", async () => {
    expect(await titles({ zip: "68512", lat: 41.2565, lng: -95.9345, dist: 5 })).toEqual([
      "Cordless drill",
      "Pressure washer",
    ]);
  });

  it("is readable by anyone and writable by no client", async () => {
    expect((await db.query("select zip from public.zip_centroids")).rows).toHaveLength(2);
    await expect(
      db.query("insert into public.zip_centroids values ('11111', 1, 1)"),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("search_filter_options", () => {
  it("returns active categories, config limits and the highest published daily rate", async () => {
    const o = await getSearchOptions(client());
    expect(o.categories).toEqual([
      { slug: "tools", name: "Tools" },
      { slug: "outdoors", name: "Outdoors & camping" },
      { slug: "party", name: "Party & events" },
      { slug: "photo-video", name: "Photo & video" },
      { slug: "kitchen", name: "Kitchen" },
      { slug: "sports", name: "Sports & fitness" },
      { slug: "garden", name: "Garden & yard" },
      { slug: "music", name: "Music & audio" },
    ]);
    expect(o).toMatchObject({
      defaultRadiusMiles: 25,
      maxRadiusMiles: 100,
      pageSize: 12,
      maxDailyRateCents: 6000,
    });
    expect(o.defaultCenter.label).toBe("Omaha, NE");
    expect(o.defaultPlace).toEqual({ city: "Omaha", zip: "68102" });
    expect(o.recentPlacesMax).toBe(3);
  });
});

describe("search: Available from (listings that open later)", () => {
  const dayOffset = (n: number) =>
    `(current_date + ${n})`;
  // Listings are written as the table owner; searching happens as anon again afterwards.
  const admin = async (sql: string, params: unknown[]) => {
    await db.exec("reset role");
    await db.query(sql, params);
    await db.exec("set role anon");
  };
  const setWindow = (key: string, opens: number, closes: number) =>
    admin(`update public.listings set opens_on = ${dayOffset(opens)}, closes_on = ${dayOffset(closes)} where id = $1`, [
      ids[key],
    ]);

  it("returns the opening date when it is still ahead, and null otherwise", async () => {
    await setWindow("1", 30, 59); // opens next month
    await setWindow("2", 0, 29); // open now
    await setWindow("3", -5, 24); // already open
    const { results } = await search();
    const by = Object.fromEntries(results.map((r) => [r.title, r.availableFrom]));
    const expected = (await db.query<{ d: string }>(`select to_char(current_date + 30, 'YYYY-MM-DD') as d`)).rows[0]
      ?.d;
    expect(by["Cordless drill"]).toBe(expected);
    expect(by["Pressure washer"]).toBeNull();
    expect(by["Camping tent"]).toBeNull();
  });

  it("keeps listings without a window (legacy) as available now", async () => {
    const { results } = await search();
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.availableFrom === null)).toBe(true);
  });

  it("shows a listing that opens later as soon as it is published, but not a closed one", async () => {
    await setWindow("1", 30, 59);
    await admin(`update public.listings set status = 'closed', opens_on = ${dayOffset(-39)}, closes_on = ${dayOffset(-10)} where id = $1`, [
      ids["2"],
    ]);
    const found = await titles();
    expect(found).toContain("Cordless drill");
    expect(found).not.toContain("Pressure washer");
  });
});
