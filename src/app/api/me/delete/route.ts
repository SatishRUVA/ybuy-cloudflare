import { z } from "zod";
import { HandoffError, callRpc } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseServerClient } from "@/lib/supabase/server";

/** GET /api/me/delete → { blockers, canDelete }. What still has to finish before the account can go. */
export async function GET() {
  return withSession([], (db) => callRpc(db, "my_deletion_blockers", {}), "deletion blockers");
}

const Body = z.strictObject({ confirm: z.literal("DELETE") });

/**
 * POST /api/me/delete { confirm: "DELETE" } → { ok }. The database refuses while rentals, auctions,
 * payouts, claims or balances are open (422 deletion_blocked, detail = counts). Otherwise the profile
 * is anonymized and the auth user is renamed, banned and signed out; financial records stay.
 */
export async function POST(request: Request) {
  return withSession(
    [],
    async (db, userId) => {
      if (!Body.safeParse(await readBody(request)).success) throw new HandoffError("invalid_request");
      const admin = getSupabaseAdminClient();
      if (!admin) throw new HandoffError("failed");
      await callRpc(db, "delete_my_account", {});
      // The profile is already anonymized; this makes sure nobody can sign in to it again.
      const { error } = await admin.auth.admin.updateUserById(userId, {
        email: `deleted-${userId}@deleted.invalid`,
        ban_duration: "876000h",
        user_metadata: {},
      });
      if (error) {
        console.error("[account] auth anonymize failed", { userId, error: error.message });
        throw new HandoffError("failed");
      }
      await (await getSupabaseServerClient())?.auth.signOut();
      return { ok: true };
    },
    "account delete",
  );
}
