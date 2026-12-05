// @vitest-environment node
import { NextRequest } from "next/server";
import { updateSession } from "./middleware";

const { getUser, getAuthenticatorAssuranceLevel } = vi.hoisted(() => ({
  getUser: vi.fn(),
  getAuthenticatorAssuranceLevel: vi.fn(),
}));

vi.mock("@/lib/env", () => ({
  isSupabaseConfigured: true,
  publicEnv: { NEXT_PUBLIC_SUPABASE_URL: "https://example.test", NEXT_PUBLIC_SUPABASE_ANON_KEY: "test" },
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser, mfa: { getAuthenticatorAssuranceLevel } } }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "staff" } } });
  getAuthenticatorAssuranceLevel.mockResolvedValue({ data: { currentLevel: "aal2" } });
});

it("keeps a staff OAuth callback on the sign-in page even with an existing MFA session", async () => {
  const response = await updateSession(new NextRequest("https://example.test/control/sign-in?flow=staff&code=oauth-code"));
  expect(response.headers.get("location")).toBeNull();
  expect(getAuthenticatorAssuranceLevel).not.toHaveBeenCalled();
});

it("still redirects an existing MFA session from the regular staff sign-in page", async () => {
  const response = await updateSession(new NextRequest("https://example.test/control/sign-in?next=%2Fcontrol%2Fconfig"));
  expect(response.headers.get("location")).toBe("https://example.test/control/config");
});
