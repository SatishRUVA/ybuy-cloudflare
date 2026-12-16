import { NextResponse } from "next/server";
import { ActivityOverviewSchema } from "@/lib/dashboard/activity-overview";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const headers = { "cache-control": "no-store" };

export async function GET() {
  const db = await getSupabaseServerClient();
  if (!db) return NextResponse.json({ error: "server_configuration" }, { status: 503, headers });
  const { data: { user }, error: authError } = await db.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers });
  const [overview, unread] = await Promise.all([
    db.rpc("activity_overview"),
    db.rpc("get_viewer_unread"),
  ]);
  if (overview.error || unread.error) {
    console.error("[activity] overview failed", { message: (overview.error ?? unread.error)?.message });
    return NextResponse.json({ error: "load_failed" }, { status: 502, headers });
  }
  const parsed = ActivityOverviewSchema.safeParse({ ...overview.data, unreadMessages: unread.data?.messages });
  if (!parsed.success) {
    console.error("[activity] invalid overview", { issues: parsed.error.issues.slice(0, 3) });
    return NextResponse.json({ error: "invalid_response" }, { status: 502, headers });
  }
  return NextResponse.json(parsed.data, { headers });
}
