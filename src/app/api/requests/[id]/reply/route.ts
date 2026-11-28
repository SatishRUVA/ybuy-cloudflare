import { HandoffError } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { ReplyInputSchema } from "@/lib/requests/schema";
import { replyToRequest } from "@/lib/requests/service";

/** POST /api/requests/:id/reply { listingId, message? } → { ok }. Owner of a published listing only. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withSession(
    [id],
    async (db) => {
      const parsed = ReplyInputSchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_request");
      return replyToRequest(db, id, parsed.data.listingId, parsed.data.message);
    },
    "request reply",
  );
}
