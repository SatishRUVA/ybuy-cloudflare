import testProjects from "./sms-test-projects.json";

type SmsEnvironment = {
  supabaseUrl?: string;
  testOtp?: string;
  testOtpEnabled?: string;
};

export function isDevTestOtpTarget(supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL): boolean {
  if (!supabaseUrl) return false;
  const url = new URL(supabaseUrl);
  return url.protocol === "https:" && !url.port
    && testProjects.some((ref) => url.hostname === `${ref}.supabase.co`);
}

export function assertAllowedTestOtp({ supabaseUrl, testOtp, testOtpEnabled }: SmsEnvironment): void {
  if (!testOtp?.trim() && (!testOtpEnabled || testOtpEnabled === "0" || testOtpEnabled === "false")) return;
  let local = false;
  if (supabaseUrl) {
    const url = new URL(supabaseUrl);
    local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.protocol === "http:";
  }
  if (!local && !isDevTestOtpTarget(supabaseUrl)) {
    throw new Error("Supabase test SMS OTPs are forbidden outside local and allowlisted dev projects.");
  }
}
