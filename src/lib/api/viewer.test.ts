import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Format from "@/lib/time/format";

const supabase = vi.hoisted(() => ({
  auth: { getUser: vi.fn(async () => ({ data: { user: { id: "00000000-0000-4000-8000-00000000000b", email: "r@example.com" } } })) },
  rpc: vi.fn(async (_fn: string, _args?: Record<string, unknown>) => ({ data: true, error: null })),
}));
const zone = vi.hoisted(() => ({ tz: "America/Los_Angeles" }));

vi.mock("@/lib/supabase/lazy", () => ({ loadSupabaseBrowserClient: async () => supabase }));
vi.mock("./profile", () => ({
  avatarUrl: () => null,
  getMyProfile: async () => ({ firstName: "Rae", lastName: null, avatarPath: null, activeMode: "renting", onboardingCompleted: true }),
}));
vi.mock("@/lib/time/format", async (orig) => ({
  ...(await orig<typeof Format>()),
  runtimeTimeZone: () => zone.tz,
}));

/** A fresh module is a new page load; sessionStorage is the browser session. */
async function pageLoad() {
  vi.resetModules();
  return (await import("./viewer")).getViewer;
}

const reports = () => supabase.rpc.mock.calls.filter(([fn]) => fn === "set_my_time_zone");

describe("getViewer reports the browser zone once per session", () => {
  beforeEach(() => {
    sessionStorage.clear();
    supabase.rpc.mockClear();
    zone.tz = "America/Los_Angeles";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  });

  it("reports once, then not again on later calls or page loads in the same session", async () => {
    const getViewer = await pageLoad();
    await getViewer();
    await getViewer();
    await (await pageLoad())();
    expect(reports()).toEqual([["set_my_time_zone", { p_time_zone: "America/Los_Angeles" }]]);
  });

  it("reports again in a new session or when the zone changed", async () => {
    await (await pageLoad())();
    zone.tz = "America/Chicago";
    await (await pageLoad())();
    sessionStorage.clear();
    await (await pageLoad())();
    expect(reports().map(([, args]) => args)).toEqual([
      { p_time_zone: "America/Los_Angeles" },
      { p_time_zone: "America/Chicago" },
      { p_time_zone: "America/Chicago" },
    ]);
  });

  it("never sends an invalid zone", async () => {
    zone.tz = "CST";
    await (await pageLoad())();
    expect(reports()).toEqual([]);
  });
});
