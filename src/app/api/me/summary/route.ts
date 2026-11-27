import { withSession } from "@/lib/handoff/route";
import { getUnread } from "@/lib/messaging/service";

/** GET /api/me/summary → { unread: { messages, notifications } } for the header. 200 · 401 · 502 · 503 */
export async function GET() {
  return withSession([], async (db) => ({ unread: await getUnread(db) }), "summary");
}
