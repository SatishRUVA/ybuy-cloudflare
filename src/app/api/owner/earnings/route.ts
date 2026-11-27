import { NextResponse } from "next/server";
import { z } from "zod";
import { EarningsResponseSchema, EarningsTabSchema } from "@/lib/payments/earnings";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

const Query = z.object({
  tab: EarningsTabSchema.default("pending"),
  page: z.coerce.number().int().min(1).max(1000).default(1),
});

/**
 * GET /api/owner/earnings?tab=pending|scheduled|paid|on_hold&page=1 → { summary, page } for the
 * signed-in owner (auth-bound functions; other owners' money is never visible).
 * 200 · 400 invalid_request · 401 · 502 · 503
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = Query.safeParse({
    tab: url.searchParams.get("tab") ?? undefined,
    page: url.searchParams.get("page") ?? undefined,
  });
  if (!parsed.success) return json({ error: "invalid_request", message: "Check the tab and page." }, 400);
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Earnings are temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to see your earnings." }, 401);
  const [summary, page] = await Promise.all([
    db.rpc("owner_earnings_summary"),
    db.rpc("owner_earnings_bookings", { p_tab: parsed.data.tab, p_page: parsed.data.page }),
  ]);
  if (summary.error || page.error) {
    console.error("[earnings] failed", { ownerId: user.id, error: (summary.error ?? page.error)?.message });
    return json({ error: "unavailable", message: "We couldn't load your earnings. Try again." }, 502);
  }
  return json(EarningsResponseSchema.parse({ summary: summary.data, page: page.data }));
}
