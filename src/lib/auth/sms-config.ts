type SmsEnvironment = {
  supabaseUrl?: string;
  testOtp?: string;
  testOtpEnabled?: string;
};

export function assertLocalTestOtp({ supabaseUrl, testOtp, testOtpEnabled }: SmsEnvironment): void {
  if (!testOtp?.trim() && (!testOtpEnabled || testOtpEnabled === "0" || testOtpEnabled === "false")) return;
  let local = false;
  if (supabaseUrl) {
    const url = new URL(supabaseUrl);
    local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.protocol === "http:";
  }
  if (!local) throw new Error("Supabase test SMS OTPs are forbidden outside local environments.");
}
