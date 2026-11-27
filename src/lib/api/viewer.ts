import { ViewerSchema, type Viewer } from "./schemas/viewer";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { avatarUrl, getMyProfile } from "./profile";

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
    unread: await getUnread(),
  });
}

/** GET /api/me/summary; counts fall back to 0 so a failed call never breaks the header. */
async function getUnread(): Promise<{ messages: number; notifications: number }> {
  try {
    const res = await fetch("/api/me/summary", { cache: "no-store" });
    if (!res.ok) return { messages: 0, notifications: 0 };
    const body = (await res.json()) as { unread?: { messages?: number; notifications?: number } };
    return { messages: body.unread?.messages ?? 0, notifications: body.unread?.notifications ?? 0 };
  } catch {
    return { messages: 0, notifications: 0 };
  }
}
