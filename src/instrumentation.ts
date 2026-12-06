import { assertAllowedTestOtp } from "@/lib/auth/sms-config";

export function register() {
  assertAllowedTestOtp({
    supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    testOtp: [process.env.GOTRUE_SMS_TEST_OTP, process.env.SUPABASE_AUTH_SMS_TEST_OTP]
      .find((value) => value?.trim()),
    testOtpEnabled: process.env.SUPABASE_SMS_TEST_OTP_ENABLED,
  });
}
