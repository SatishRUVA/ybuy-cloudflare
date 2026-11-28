import { z } from "zod";
import { withSession } from "@/lib/handoff/route";
import { getUnread } from "@/lib/messaging/service";
import type { RpcClient } from "@/lib/search/service";

async function unpaidBalanceCents(db: RpcClient): Promise<number> {
  const { data, error } = await db.rpc("my_unpaid_balance_cents", {});
  if (error) throw new Error(`my_unpaid_balance_cents: ${error.message}`);
  return z.number().int().parse(data ?? 0);
}

/**
 * GET /api/me/summary → { unread: { messages, notifications }, unpaidBalanceCents } for the
 * header badge and the /activity banner. 200 · 401 · 502 · 503
 */
export async function GET() {
  return withSession(
    [],
    async (db) => {
      const [unread, cents] = await Promise.all([getUnread(db), unpaidBalanceCents(db)]);
      return { unread, unpaidBalanceCents: cents };
    },
    "summary",
  );
}
