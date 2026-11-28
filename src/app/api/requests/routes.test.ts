// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ rpc, auth: { getUser } }),
}));

import { POST as review } from "../bookings/[id]/review/route";
import { POST as reply } from "./[id]/reply/route";
import { GET, POST } from "./route";

const ID = "60000000-0000-4000-8000-000000000001";
const LISTING = "40000000-0000-4000-8000-000000000001";
const post = (body?: unknown) =>
  new Request("http://x.test", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = { params: Promise.resolve({ id: ID }) };

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  rpc.mockResolvedValue({ data: { id: ID }, error: null });
});
afterEach(() => vi.clearAllMocks());

describe("requests API", () => {
  it("401 signed out", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await POST(post({ title: "Ladder" }))).status).toBe(401);
  });

  it("creates with nulls for omitted fields and rejects bad input before the database", async () => {
    expect((await POST(post({ title: "Carpet cleaner", zip: "68102" }))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("create_item_request", {
      p_title: "Carpet cleaner",
      p_description: null,
      p_category: null,
      p_zip: "68102",
      p_from: null,
      p_to: null,
    });
    rpc.mockClear();
    for (const body of [{ title: "x" }, { title: "Ladder", zip: "1234" }, { title: "Ladder", extra: 1 }]) {
      expect((await POST(post(body))).status).toBe(422);
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("lists by scope and rejects an unknown scope", async () => {
    rpc.mockResolvedValueOnce({ data: { items: [] }, error: null });
    expect((await GET(new Request("http://x.test/api/requests?scope=mine"))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("list_item_requests", { p_scope: "mine", p_zip: null });
    expect((await GET(new Request("http://x.test/api/requests?scope=all"))).status).toBe(422);
  });

  it("reply maps database codes", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "already_replied" } });
    expect((await reply(post({ listingId: LISTING }), ctx)).status).toBe(409);
    rpc.mockResolvedValueOnce({ data: null, error: { message: "own_request" } });
    expect((await reply(post({ listingId: LISTING }), ctx)).status).toBe(422);
    expect((await reply(post({ listingId: "nope" }), ctx)).status).toBe(422);
  });
});

describe("review API", () => {
  it("validates the rating before the database and maps codes", async () => {
    for (const body of [{ rating: 6 }, { rating: 0 }, { rating: 2.5 }, {}]) {
      expect((await review(post(body), ctx)).status).toBe(422);
    }
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: null, error: { message: "review_exists" } });
    expect((await review(post({ rating: 5 }), ctx)).status).toBe(409);
  });
});
