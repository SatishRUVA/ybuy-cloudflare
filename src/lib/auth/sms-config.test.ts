// @vitest-environment node
import { execFileSync } from "node:child_process";
import { assertLocalTestOtp } from "./sms-config";

it.each(["http://localhost:54321", "http://127.0.0.1:55321", "http://[::1]:54321"])("permits test OTPs only on local HTTP: %s", (supabaseUrl) => {
  expect(() => assertLocalTestOtp({ supabaseUrl, testOtp: "test-only" })).not.toThrow();
});
it.each([undefined, "https://project.supabase.co", "http://localhost.evil.test", "https://localhost"])("fails closed for a non-local target %s", (supabaseUrl) => {
  expect(() => assertLocalTestOtp({ supabaseUrl, testOtpEnabled: "1" })).toThrow("forbidden");
});
it("allows hosted real-SMS startup without applying the checked-in local Auth config", () => {
  expect(() => assertLocalTestOtp({ supabaseUrl: "https://project.supabase.co" })).not.toThrow();
  expect(() => execFileSync(process.execPath, ["scripts/auth/check-sms-config.mjs"], {
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
      GOTRUE_SMS_TEST_OTP: "", SUPABASE_AUTH_SMS_TEST_OTP: "", SUPABASE_SMS_TEST_OTP_ENABLED: "0" }, stdio: "pipe",
  })).not.toThrow();
});
it("rejects explicitly applying local test config to a hosted target", () => {
  expect(() => execFileSync(process.execPath, ["scripts/auth/check-sms-config.mjs", "--config", "supabase/config.jsonc"], {
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co" }, stdio: "pipe",
  })).toThrow();
});
it.each(["GOTRUE_SMS_TEST_OTP", "SUPABASE_AUTH_SMS_TEST_OTP", "SUPABASE_SMS_TEST_OTP_ENABLED"])("rejects hosted startup with %s independently of the local config", (key) => {
  expect(() => execFileSync(process.execPath, ["scripts/auth/check-sms-config.mjs"], {
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
      GOTRUE_SMS_TEST_OTP: "", SUPABASE_AUTH_SMS_TEST_OTP: "", SUPABASE_SMS_TEST_OTP_ENABLED: "0", [key]: "1" },
    stdio: "pipe",
  })).toThrow();
});
