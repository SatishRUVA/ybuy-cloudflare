import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
let client: unknown;
vi.mock("@/lib/supabase/anon", () => ({ getSupabaseAnonClient: () => client }));

import { GET } from "./route";
import { GET as GET_OPTIONS } from "./options/route";

const ROW = {
  id: "30000000-0000-4000-8000-000000000001",
  title: "Cordless drill",
  category_slug_out: "tools",
  category_name: "Tools",
  daily_rate_cents: 1500,
  approx_area: "Dundee",
  approx_lat: 41.26,
  approx_lng: -95.98,
  distance_meters: 3700,
  delivery_enabled: false,
  trip_fee_cents: null,
  bidding_enabled: false,
  photo_path: null,
  total_count: "1",
};
const call = (qs = "") => GET(new Request(`http://x.test/api/search${qs}`));

beforeEach(() => {
  rpc.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  client = { rpc };
});

describe("GET /api/search", () => {
  it("passes validated filters to search_listings and returns mapped, cacheable results", async () => {
    rpc.mockResolvedValue({ data: [ROW], error: null });
    const res = await call("?q=drill&max=20&delivery=1&sort=price_asc&page=2");
    expect(rpc).toHaveBeenCalledWith(
      "search_listings",
      expect.objectContaining({
        q: "drill",
        max_price_cents: 2000,
        delivery_only: true,
        sort_by: "price_asc",
        page_number: 2,
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("s-maxage");
    const body = await res.json();
    expect(body).toMatchObject({ total: 1, page: 2 });
    expect(body.results[0]).toMatchObject({
      title: "Cordless drill",
      dailyRateCents: 1500,
      area: "Dundee",
    });
    expect(JSON.stringify(body)).not.toMatch(/address/i);
  });

  it("answers 400 for invalid parameters without touching the database", async () => {
    const res = await call("?sort=bogus");
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_params" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers 502 when the database fails, 503 when Supabase isn't configured", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await call()).status).toBe(502);
    client = null;
    expect((await call()).status).toBe(503);
  });
});

describe("GET /api/search/options", () => {
  it("returns the filter options", async () => {
    rpc.mockResolvedValue({
      data: {
        categories: [{ slug: "tools", name: "Tools" }],
        defaultCenter: { lat: 41.2, lng: -95.9, label: "Omaha, NE" },
        defaultPlace: { city: "Omaha", zip: "68102" },
        recentPlacesMax: 3,
        defaultRadiusMiles: 25,
        maxRadiusMiles: 100,
        pageSize: 12,
        maxDailyRateCents: 6000,
      },
      error: null,
    });
    const res = await GET_OPTIONS();
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("search_filter_options");
  });
});
