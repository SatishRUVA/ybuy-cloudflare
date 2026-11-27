import { NextResponse } from "next/server";
import { getBadges } from "@/lib/dashboard/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };

/** GET /api/me/badges → { renting, owning } for the mode switch. 401 when signed out. */
export async function GET() {
  const db = await getSupabaseServerClient();
  if (!db) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  try {
    return NextResponse.json(await getBadges(db), { headers: NO_STORE });
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 502, headers: NO_STORE });
  }
}
