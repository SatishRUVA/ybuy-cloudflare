import { HandoffError } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { ReportBodySchema } from "@/lib/messaging/schema";
import { reportMessage } from "@/lib/messaging/service";

/** POST /api/messages/:id/report { reason } → { ok }. Not your own message. 200 · 401 · 404 · 422 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withSession(
    [],
    async (db) => {
      if (!/^[1-9]\d{0,14}$/.test(id)) throw new HandoffError("message_not_found");
      const parsed = ReportBodySchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_request");
      await reportMessage(db, Number.parseInt(id, 10), parsed.data.reason);
      return { ok: true };
    },
    "message report",
  );
}
