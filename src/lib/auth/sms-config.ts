import testProjects from "./sms-test-projects.json";

export function isDevTestOtpTarget(supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL): boolean {
  if (!supabaseUrl) return false;
  const url = new URL(supabaseUrl);
  return url.protocol === "https:" && !url.port
    && testProjects.some((ref) => url.hostname === `${ref}.supabase.co`);
}
