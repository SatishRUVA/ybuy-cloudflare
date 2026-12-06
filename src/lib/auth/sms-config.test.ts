// @vitest-environment node
import { isDevTestOtpTarget } from "./sms-config";

it("limits the test hint to the exact dev project regardless of NODE_ENV", () => {
  for (const environment of ["development", "production"] as const) {
    vi.stubEnv("NODE_ENV", environment);
    expect(isDevTestOtpTarget("https://pchowdsutookdorsprec.supabase.co")).toBe(true);
  }
  vi.unstubAllEnvs();
});

it.each([
  undefined, "http://localhost:54321", "https://xwmnfnhnnxxaarbfkqrp.supabase.co",
  "https://pchowdsutookdorsprec.supabase.co.evil.test", "http://pchowdsutookdorsprec.supabase.co",
])("does not show test instructions for another target: %s", (target) => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
  expect(isDevTestOtpTarget(target)).toBe(false);
  vi.unstubAllEnvs();
});
