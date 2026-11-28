import { z } from "zod";
import { HandoffError, callRpc } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";

const Body = z.strictObject({
  kind: z.enum(["contact", "problem"]),
  topic: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(10000),
  bookingId: z.uuid().optional(),
});

/** POST /api/support { kind, topic, message, bookingId? } → { id }. Rate limit and booking party checked in the database. */
export async function POST(request: Request) {
  return withSession(
    [],
    async (db) => {
      const parsed = Body.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_request");
      const b = parsed.data;
      return callRpc(db, "submit_support_request", {
        p_kind: b.kind,
        p_topic: b.topic,
        p_message: b.message,
        p_booking: b.bookingId ?? null,
      });
    },
    "support request",
  );
}
