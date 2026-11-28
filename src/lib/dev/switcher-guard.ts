// Dev profile switcher guard. Pure (no server-only) so it can be unit tested.
export const TEST_EMAIL_DOMAIN = "@ybuy.test";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

type Env = Partial<Record<string, string | undefined>>;

export function isLocalSiteUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** NODE_ENV=development AND ENABLE_DEV_SWITCHER=1 AND a localhost site URL. */
export function devSwitcherEnabled(env: Env = process.env): boolean {
  return (
    env.NODE_ENV === "development" &&
    env.ENABLE_DEV_SWITCHER === "1" &&
    isLocalSiteUrl(env.NEXT_PUBLIC_SITE_URL)
  );
}

export function isTestEmail(email: unknown): email is string {
  return typeof email === "string" && email.toLowerCase().endsWith(TEST_EMAIL_DOMAIN);
}
