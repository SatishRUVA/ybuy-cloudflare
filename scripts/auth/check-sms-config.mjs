import { existsSync, readFileSync } from "node:fs";
import testProjects from "../../src/lib/auth/sms-test-projects.json" with { type: "json" };

const environment = process.env.NODE_ENV ?? "development";
for (const file of [`.env.${environment}.local`, ".env.local", `.env.${environment}`, ".env"]) {
  if (existsSync(file)) process.loadEnvFile(file);
}

function assertAllowed(target) {
  const url = new URL(target ?? "https://invalid.example");
  const local = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const dev = url.protocol === "https:" && !url.port
    && testProjects.some((ref) => url.hostname === `${ref}.supabase.co`);
  if (!local && !dev) {
    throw new Error("Supabase test SMS OTPs are forbidden outside local and allowlisted dev projects.");
  }
}

const envTests = [process.env.GOTRUE_SMS_TEST_OTP, process.env.SUPABASE_AUTH_SMS_TEST_OTP]
  .some((value) => value?.trim());
const flag = process.env.SUPABASE_SMS_TEST_OTP_ENABLED;
if (envTests || (flag && flag !== "0" && flag !== "false")) {
  assertAllowed(process.env.NEXT_PUBLIC_SUPABASE_URL);
}

// Checked-in local Auth config does not configure a hosted app's Auth server.
const configIndex = process.argv.indexOf("--config");
if (configIndex !== -1) {
  const path = process.argv[configIndex + 1];
  if (!path || path.startsWith("--")) throw new Error("--config requires a local Supabase config path.");
  const config = JSON.parse(readFileSync(path, "utf8"));
  if (Object.keys(config.auth?.sms?.test_otp ?? {}).length > 0) {
    assertAllowed(process.env.NEXT_PUBLIC_SUPABASE_URL ?? config.auth?.site_url);
  }
}
