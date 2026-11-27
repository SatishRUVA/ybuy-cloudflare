import { z } from "zod";
import { HandoffError } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { listNotifications, markNotificationsRead } from "@/lib/messaging/service";

/** GET /api/me/notifications?before=<id> → { items } newest first, 30 per page. 200 · 401 */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("before");
  const before = raw === null ? undefined : Number.parseInt(raw, 10);
  return withSession(
    [],
    async (db) => {
      if (before !== undefined && !(Number.isInteger(before) && before > 0)) throw new HandoffError("invalid_request");
      return listNotifications(db, before);
    },
    "notifications list",
  );
}

const PatchSchema = z.strictObject({ ids: z.array(z.number().int().positive()).min(1).max(100).optional() });

/** PATCH /api/me/notifications { ids? } → { updated }. No ids marks everything read. */
export async function PATCH(request: Request) {
  return withSession(
    [],
    async (db) => {
      const parsed = PatchSchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_request");
      return { updated: await markNotificationsRead(db, parsed.data.ids) };
    },
    "notifications read",
  );
}
