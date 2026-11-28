import { z } from "zod";
import { HandoffError, callRpc } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { getSupabaseServerClient } from "@/lib/supabase/server";

/** GET /api/me/delete → { blockers, canDelete }. What still has to finish before the account can go. */
export async function GET() {
  return withSession([], (db) => callRpc(db, "my_deletion_blockers", {}), "deletion blockers");
}

const Body = z.strictObject({ confirm: z.literal("DELETE") });

/**
 * POST /api/me/delete { confirm: "DELETE" } → { ok }. The database refuses while rentals, auctions,
 * payouts, claims or balances are open (422 deletion_blocked, detail = counts). Otherwise the database
 * anonymizes the profile and the auth user (no ban: the person can sign up again as a new user); financial
 * records stay under the anonymous id.
 */
export async function POST(request: Request) {
  return withSession(
    [],
    async (db) => {
      if (!Body.safeParse(await readBody(request)).success) throw new HandoffError("invalid_request");
      await callRpc(db, "delete_my_account", {});
      await (await getSupabaseServerClient())?.auth.signOut();
      return { ok: true };
    },
    "account delete",
  );
}
