import { HandoffError } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { SendBodySchema } from "@/lib/messaging/schema";
import { listMessages, markThreadRead, sendMessage, sendMessagePhoto } from "@/lib/messaging/service";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/bookings/:id/messages?before=<message id> → the thread (latest 50, oldest first, role
 * labels, no phone numbers). Marks it read for the caller. 200 · 401 · 404 · 422 (thread closed).
 */
export async function GET(request: Request, { params }: Ctx) {
  const { id } = await params;
  const raw = new URL(request.url).searchParams.get("before");
  const before = raw === null ? undefined : Number.parseInt(raw, 10);
  return withSession(
    [id],
    async (db) => {
      if (before !== undefined && !(Number.isInteger(before) && before > 0)) throw new HandoffError("invalid_request");
      const thread = await listMessages(db, id, before);
      if (before === undefined) await markThreadRead(db, id);
      return thread;
    },
    "messages list",
  );
}

/** POST /api/bookings/:id/messages { body } → the saved message (phone numbers hidden). 200 · 401 · 404 · 422 · 429 */
export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  return withSession(
    [id],
    async (db) => {
      const parsed = SendBodySchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_message");
      return "body" in parsed.data
        ? sendMessage(db, id, parsed.data.body)
        : sendMessagePhoto(db, id, parsed.data.photoPath);
    },
    "message send",
  );
}
