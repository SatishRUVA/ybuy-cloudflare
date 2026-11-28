// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
vi.mock("@/lib/supabase/anon", () => ({ getSupabaseAnonClient: () => ({ rpc }) }));

import { GET } from "./route";

const ID = "5eed0000-0000-4000-8000-000000000001";
const call = (qs = "") =>
  GET(new Request(`http://x/api/listings/${ID}/availability${qs}`), {
    params: Promise.resolve({ id: ID }),
  });

beforeEach(() => rpc.mockReset());

describe("GET /api/listings/:id/availability", () => {
  it("passes the quantity to the database and collapses days into ranges", async () => {
    rpc.mockResolvedValue({ data: ["2099-03-10", "2099-03-11", "2099-03-14"], error: null });
    const res = await call("?qty=2");
    expect(res.status).toBe(200);
    expect(rpc.mock.calls[0]![1]).toMatchObject({ target: ID, p_quantity: 2 });
    expect(await res.json()).toEqual({
      unavailableRanges: [
        { startsOn: "2099-03-10", endsOn: "2099-03-11" },
        { startsOn: "2099-03-14", endsOn: "2099-03-14" },
      ],
    });
  });

  it("defaults to one unit and rejects a bad quantity", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    expect((await call()).status).toBe(200);
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_quantity: 1 });
    expect((await call("?qty=0")).status).toBe(400);
  });

  it("answers 502 when the database fails", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    expect((await call("?qty=1")).status).toBe(502);
  });
});
