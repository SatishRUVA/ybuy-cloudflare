import { NextResponse } from "next/server";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { parseFiltersStrict } from "@/lib/search/filters";
import { searchListings } from "@/lib/search/service";

/** Short shared cache: search results are public, and a few seconds of staleness is fine. */
const CACHE = "public, max-age=0, s-maxage=30, stale-while-revalidate=60";

/** GET /api/search?q&lat&lng&from&to&min&max&dist&cat&delivery&bidding&sort&page */
export async function GET(request: Request) {
  const parsed = parseFiltersStrict(new URL(request.url).searchParams);
  if (!parsed.ok) {
    return NextResponse.json({ error: "invalid_params", issues: parsed.issues }, { status: 400 });
  }
  const sessionClient = await getSupabaseServerClient();
  const user = sessionClient ? (await sessionClient.auth.getUser()).data.user : null;
  const client = user ? sessionClient : getSupabaseAnonClient();
  if (!client) return NextResponse.json({ error: "search_unavailable" }, { status: 503 });

  try {
    const body = await searchListings(client, parsed.filters);
    return NextResponse.json(body, { headers: { "cache-control": user ? "private, no-store" : CACHE } });
  } catch (err) {
    console.error("[search] failed", err);
    return NextResponse.json({ error: "search_failed" }, { status: 502 });
  }
}
