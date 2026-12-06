import { ViewerSchema, type Viewer } from "./schemas/viewer";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { avatarUrl, getMyProfile } from "./profile";
import { isValidTimeZone, runtimeTimeZone } from "@/lib/time/format";

const ZONE_KEY = "ybuy.timeZoneReported";

/** At most once per browser session (and per page load if storage is blocked). */
let zoneReported = false;
function shouldReportZone(tz: string): boolean {
  if (zoneReported) return false;
  zoneReported = true;
  try {
    if (sessionStorage.getItem(ZONE_KEY) === tz) return false;
    sessionStorage.setItem(ZONE_KEY, tz);
  } catch {
    // Storage unavailable: the module flag still limits it to once per page load.
  }
  return true;
}

/**
 * The current visitor as the header needs them. Unread counts have no endpoint yet
 * (docs/api-gaps.md#viewer-summary) and are 0 for real sessions.
 */
export async function getViewer(): Promise<Viewer> {
  // Dev-only mock session. The condition is inlined (not a shared constant) so the production
  // build constant-folds it to `false` and drops the fixture import entirely.
  if (process.env.NODE_ENV !== "production" && process.env.NEXT_PUBLIC_DEV_MOCK_SESSION === "1") {
    const { devMockViewer } = await import("@/lib/fixtures/dev-session");
    return ViewerSchema.parse(devMockViewer);
  }

  const supabase = await loadSupabaseBrowserClient();
  if (!supabase) return { status: "signed-out" };

  const { data } = await supabase.auth.getUser();
  if (!data.user) return { status: "signed-out" };

  // Times rule: emails use profiles.time_zone. The RPC saves it when it changed (IANA only).
  const tz = runtimeTimeZone();
  if (isValidTimeZone(tz) && shouldReportZone(tz)) {
    void Promise.resolve(supabase.rpc("set_my_time_zone", { p_time_zone: tz })).catch(() => undefined);
  }

  const profile = await getMyProfile();
  const name = [profile.firstName, profile.lastName].filter(Boolean).join(" ").trim();
  return ViewerSchema.parse({
    status: "signed-in",
    user: {
      id: data.user.id,
      displayName: name || data.user.email || "YBuy member",
      avatarUrl: avatarUrl(profile.avatarPath),
    },
    mode: profile.activeMode,
    onboardingComplete: profile.onboardingCompleted,
    ...(await getSummary()),
  });
}

type Summary = { unread: { messages: number; notifications: number }; unpaidBalanceCents: number };
const EMPTY_SUMMARY: Summary = { unread: { messages: 0, notifications: 0 }, unpaidBalanceCents: 0 };

/** GET /api/me/summary; values fall back to 0 so a failed call never breaks the header. */
async function getSummary(): Promise<Summary> {
  try {
    const res = await fetch("/api/me/summary", { cache: "no-store" });
    if (!res.ok) return EMPTY_SUMMARY;
    const body = (await res.json()) as {
      unread?: { messages?: number; notifications?: number };
      unpaidBalanceCents?: number;
    };
    return {
      unread: { messages: body.unread?.messages ?? 0, notifications: body.unread?.notifications ?? 0 },
      unpaidBalanceCents: body.unpaidBalanceCents ?? 0,
    };
  } catch {
    return EMPTY_SUMMARY;
  }
}
