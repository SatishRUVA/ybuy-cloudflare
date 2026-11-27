import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const limit = vi.fn();
let client: unknown;
vi.mock("@/lib/supabase/anon", () => ({ getSupabaseAnonClient: () => client }));

import { GET } from "./route";

const call = (zip?: string) =>
  GET(new Request(`http://x.test/api/search/zip${zip ? `?zip=${zip}` : ""}`));

beforeEach(() => {
  limit.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  client = { from: () => ({ select: () => ({ eq: () => ({ limit }) }) }) };
});

describe("GET /api/search/zip", () => {
  it("returns the centroid of a known ZIP", async () => {
    limit.mockResolvedValue({ data: [{ zip: "68132", lat: 41.2, lng: -95.9 }], error: null });
    const res = await call("68132");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ zip: "68132", lat: 41.2, lng: -95.9 });
  });

  it("404s an unknown ZIP, 400s a malformed one, 502s on database errors", async () => {
    limit.mockResolvedValue({ data: [], error: null });
    expect((await call("00000")).status).toBe(404);
    expect((await call("6813")).status).toBe(400);
    expect((await call()).status).toBe(400);
    limit.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await call("68132")).status).toBe(502);
  });
});
