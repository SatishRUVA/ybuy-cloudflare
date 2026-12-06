// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const anonRpc = vi.fn();
const adminRpc = vi.fn();
const getUser = vi.fn();
vi.mock("@/lib/supabase/anon", () => ({ getSupabaseAnonClient: () => ({ rpc: anonRpc }) }));
vi.mock("@/lib/supabase/admin", () => ({ getSupabaseAdminClient: () => ({ rpc: adminRpc }) }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ auth: { getUser } }),
}));

import { POST as autocomplete } from "./autocomplete/route";
import { GET as details } from "./details/route";
import { resetPlacesConfigCache } from "@/lib/places/guard";

const SESSION = "8f1c6a52-3b0e-4f6e-9a55-0d3c1b2a4e11";
const LISTING = "60000000-0000-4000-8000-000000000001";
const googleFetch = vi.fn();
const realFetch = globalThis.fetch;

const post = (body: unknown) =>
  new Request("http://x.test/api/places/autocomplete", { method: "POST", body: JSON.stringify(body) });
const get = (params: Record<string, string>) =>
  details(new Request(`http://x.test/api/places/details?${new URLSearchParams(params)}`));
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
  resetPlacesConfigCache();
  process.env.GOOGLE_MAPS_API_KEY = "test-key";
  process.env.GOOGLE_PLACES_API_BASE = "http://google.test";
  anonRpc.mockResolvedValue({ data: { places: { minChars: 3, countries: ["us"] } }, error: null });
  adminRpc.mockImplementation(async (fn: string) =>
    fn === "places_rate_hit" ? { data: true, error: null } : { data: null, error: null },
  );
  getUser.mockResolvedValue({ data: { user: null } });
  vi.spyOn(console, "error").mockImplementation(() => {});
  globalThis.fetch = googleFetch as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  googleFetch.mockReset();
  vi.clearAllMocks();
  delete process.env.GOOGLE_MAPS_API_KEY;
  delete process.env.GOOGLE_PLACES_API_BASE;
});

describe("POST /api/places/autocomplete", () => {
  it("looks up the caller while loading config without bypassing the rate limit", async () => {
    let resolveConfig!: (value: { data: { places: { minChars: number; countries: string[] } }; error: null }) => void;
    anonRpc.mockReturnValue(new Promise((resolve) => { resolveConfig = resolve; }));
    googleFetch.mockResolvedValue(ok({ suggestions: [] }));
    const response = autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "address" }));
    await vi.waitFor(() => expect(getUser).toHaveBeenCalled());
    expect(adminRpc).not.toHaveBeenCalled();
    resolveConfig({ data: { places: { minChars: 3, countries: ["us"] } }, error: null });
    expect((await response).status).toBe(200);
    expect(adminRpc).toHaveBeenCalledWith("places_rate_hit", { p_key: expect.stringMatching(/^ip:/) });
  });

  it("returns suggestions and sends the key, session, country and types to Google only", async () => {
    googleFetch.mockResolvedValue(
      ok({
        suggestions: [
          {
            placePrediction: {
              placeId: "ChIJ123456789",
              text: { text: "1 Main St, Omaha, NE, USA" },
              structuredFormat: { mainText: { text: "1 Main St" }, secondaryText: { text: "Omaha, NE, USA" } },
            },
          },
          { queryPrediction: { text: { text: "ignored" } } },
        ],
      }),
    );
    const res = await autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "address" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      suggestions: [{ placeId: "ChIJ123456789", main: "1 Main St", secondary: "Omaha, NE, USA" }],
    });
    const [url, init] = googleFetch.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("http://google.test/v1/places:autocomplete");
    expect(init.headers["x-goog-api-key"]).toBe("test-key");
    const sent = JSON.parse(String(init.body));
    expect(sent).toMatchObject({ input: "1 Main", sessionToken: SESSION, includedRegionCodes: ["us"] });
    expect(sent.includedPrimaryTypes).toContain("street_address");
  });

  it("uses city types for the profile field and skips Google below the minimum length", async () => {
    googleFetch.mockResolvedValue(ok({ suggestions: [] }));
    await autocomplete(post({ input: "Oma", sessionToken: SESSION, kind: "city" }));
    expect(JSON.parse(String((googleFetch.mock.calls[0]![1] as RequestInit).body)).includedPrimaryTypes).toEqual([
      "locality",
      "postal_code",
    ]);
    googleFetch.mockClear();
    const short = await autocomplete(post({ input: "Om", sessionToken: SESSION, kind: "city" }));
    expect(await short.json()).toEqual({ suggestions: [] });
    expect(googleFetch).not.toHaveBeenCalled();
  });

  it("falls back to manual typing when Google fails or no key is set", async () => {
    googleFetch.mockResolvedValue(new Response("nope", { status: 500 }));
    const failed = await autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "address" }));
    expect(failed.status).toBe(502);
    expect((await failed.json()).suggestions).toEqual([]);

    googleFetch.mockRejectedValue(new Error("offline"));
    expect((await autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "address" }))).status).toBe(502);

    delete process.env.GOOGLE_MAPS_API_KEY;
    googleFetch.mockClear();
    const off = await autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "address" }));
    expect(off.status).toBe(503);
    expect(googleFetch).not.toHaveBeenCalled();
  });

  it("rate limits per caller before calling Google", async () => {
    adminRpc.mockResolvedValue({ data: false, error: null });
    const res = await autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "address" }));
    expect(res.status).toBe(429);
    expect(googleFetch).not.toHaveBeenCalled();
    expect(adminRpc).toHaveBeenCalledWith("places_rate_hit", { p_key: expect.stringMatching(/^ip:/) });
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    await autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "address" }));
    expect(adminRpc).toHaveBeenLastCalledWith("places_rate_hit", { p_key: "user:u1" });
  });

  it("rejects malformed bodies", async () => {
    expect((await autocomplete(post({ input: "x".repeat(200), sessionToken: SESSION, kind: "address" }))).status).toBe(400);
    expect((await autocomplete(post({ input: "1 Main", sessionToken: "nope", kind: "address" }))).status).toBe(400);
    expect((await autocomplete(post({ input: "1 Main", sessionToken: SESSION, kind: "x" }))).status).toBe(400);
  });
});

const PLACE = {
  id: "ChIJ123456789",
  addressComponents: [
    { longText: "1234", shortText: "1234", types: ["street_number"] },
    { longText: "Main Street", shortText: "Main St", types: ["route"] },
    { longText: "Dundee", shortText: "Dundee", types: ["neighborhood"] },
    { longText: "Omaha", shortText: "Omaha", types: ["locality"] },
    { longText: "Nebraska", shortText: "NE", types: ["administrative_area_level_1"] },
    { longText: "68132", shortText: "68132", types: ["postal_code"] },
  ],
  location: { latitude: 41.26, longitude: -95.97 },
};

describe("GET /api/places/details", () => {
  it("returns address parts, asks Google for essentials only and never returns coordinates", async () => {
    googleFetch.mockResolvedValue(ok(PLACE));
    const res = await get({ placeId: "ChIJ123456789", sessionToken: SESSION, kind: "address" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      placeId: "ChIJ123456789",
      street: "1234 Main St",
      city: "Omaha",
      state: "NE",
      zip: "68132",
      neighborhood: "Dundee",
      withinDeliveryArea: null,
    });
    const [url, init] = googleFetch.mock.calls[0] as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toContain(`/v1/places/ChIJ123456789?sessionToken=${SESSION}`);
    expect(init.headers["x-goog-fieldmask"]).toBe("id,addressComponents,location");
  });

  it("checks the delivery radius on the server for a listing and returns only yes/no", async () => {
    googleFetch.mockResolvedValue(ok(PLACE));
    adminRpc.mockImplementation(async (fn: string) =>
      fn === "places_rate_hit" ? { data: true, error: null } : { data: false, error: null },
    );
    const body = await (await get({ placeId: "ChIJ123456789", sessionToken: SESSION, kind: "address", listingId: LISTING })).json();
    expect(body.withinDeliveryArea).toBe(false);
    expect(adminRpc).toHaveBeenCalledWith("listing_delivery_point_check", { target: LISTING, p_lat: 41.26, p_lng: -95.97 });
    expect(JSON.stringify(body)).not.toContain("41.26");
  });

  it("maps a city pick without a ZIP to the nearest ZIP from our own centroids", async () => {
    googleFetch.mockResolvedValue(
      ok({ ...PLACE, addressComponents: PLACE.addressComponents.filter((c) => !c.types.includes("postal_code")) }),
    );
    adminRpc.mockImplementation(async (fn: string) =>
      fn === "nearest_zip" ? { data: "68102", error: null } : { data: true, error: null },
    );
    const body = await (await get({ placeId: "ChIJ123456789", sessionToken: SESSION, kind: "place" })).json();
    expect(body.zip).toBe("68102");
  });

  it("falls back on Google failure, rejects bad ids and rate limits", async () => {
    googleFetch.mockResolvedValue(new Response("x", { status: 403 }));
    expect((await get({ placeId: "ChIJ123456789", sessionToken: SESSION, kind: "address" })).status).toBe(502);
    expect((await get({ placeId: "../etc", sessionToken: SESSION, kind: "address" })).status).toBe(400);
    adminRpc.mockResolvedValue({ data: false, error: null });
    expect((await get({ placeId: "ChIJ123456789", sessionToken: SESSION, kind: "address" })).status).toBe(429);
  });
});
