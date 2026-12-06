// @vitest-environment node
import { execFileSync } from "node:child_process";
import { assertAllowedTestOtp } from "./sms-config";

it.each(["http://localhost:54321", "http://127.0.0.1:55321", "http://[::1]:54321"])("permits test OTPs only on local HTTP: %s", (supabaseUrl) => {
  expect(() => assertAllowedTestOtp({ supabaseUrl, testOtp: "test-only" })).not.toThrow();
});
it.each([undefined, "https://project.supabase.co", "http://localhost.evil.test", "https://localhost"])("fails closed for a non-local target %s", (supabaseUrl) => {
  expect(() => assertAllowedTestOtp({ supabaseUrl, testOtpEnabled: "1" })).toThrow("forbidden");
});
it("allows hosted real-SMS startup without applying the checked-in local Auth config", () => {
  expect(() => assertAllowedTestOtp({ supabaseUrl: "https://project.supabase.co" })).not.toThrow();
  expect(() => execFileSync(process.execPath, ["scripts/auth/check-sms-config.mjs"], {
    env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
      GOTRUE_SMS_TEST_OTP: "", SUPABASE_AUTH_SMS_TEST_OTP: "", SUPABASE_SMS_TEST_OTP_ENABLED: "0" }, stdio: "pipe",
  })).not.toThrow();
});

it.each(["development", "production"] as const)("allows only the dev project with test OTPs under NODE_ENV=%s", (NODE_ENV) => {
  const supabaseUrl = "https://pchowdsutookdorsprec.supabase.co";
  expect(() => assertAllowedTestOtp({ supabaseUrl, testOtpEnabled: "1" })).not.toThrow();
  expect(() => execFileSync(process.execPath, ["scripts/auth/check-sms-config.mjs", "--config", "supabase/config.jsonc"], {
    env: { ...process.env, NODE_ENV, NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      GOTRUE_SMS_TEST_OTP: "", SUPABASE_AUTH_SMS_TEST_OTP: "", SUPABASE_SMS_TEST_OTP_ENABLED: "1" }, stdio: "pipe",
  })).not.toThrow();
});

it.each([
  "https://xwmnfnhnnxxaarbfkqrp.supabase.co",
  "https://pchowdsutookdorsprec.supabase.co.evil.test",
  "http://pchowdsutookdorsprec.supabase.co",
  "https://pchowdsutookdorsprec.supabase.co:8443",
])("rejects production and lookalike targets with test OTPs: %s", (supabaseUrl) => {
  expect(() => assertAllowedTestOtp({ supabaseUrl, testOtpEnabled: "1" })).toThrow("forbidden");
  expect(() => execFileSync(process.execPath, ["scripts/auth/check-sms-config.mjs"], {
    env: { ...process.env, NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      GOTRUE_SMS_TEST_OTP: "", SUPABASE_AUTH_SMS_TEST_OTP: "", SUPABASE_SMS_TEST_OTP_ENABLED: "1" }, stdio: "pipe",
  })).toThrow();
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
