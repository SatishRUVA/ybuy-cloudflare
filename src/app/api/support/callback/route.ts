import { z } from "zod";
import { readBody, withSession } from "@/lib/handoff/route";
import { callRpc, HandoffError } from "@/lib/handoff/service";

const Request = z.strictObject({
  start: z.iso.datetime({ offset: true }),
  topic: z.string().trim().min(1).max(120),
  bookingId: z.uuid().optional(),
  note: z.string().trim().max(10000).optional(),
  ticketId: z.uuid().optional(),
});
const Cancellation = z.strictObject({ ticketId: z.uuid() });

export async function GET() {
  return withSession([], (db) => callRpc(db, "my_callback_state", {}), "callback state");
}

export async function POST(request: globalThis.Request) {
  return withSession([], async (db) => {
    const body = Request.safeParse(await readBody(request));
    if (!body.success) throw new HandoffError("invalid_request");
    return callRpc(db, "request_callback", {
      p_start: body.data.start,
      p_topic: body.data.topic,
      p_booking: body.data.bookingId ?? null,
      p_note: body.data.note ?? null,
      p_ticket: body.data.ticketId ?? null,
    });
  }, "request callback");
}

export async function DELETE(request: globalThis.Request) {
  return withSession([], async (db) => {
    const body = Cancellation.safeParse(await readBody(request));
    if (!body.success) throw new HandoffError("invalid_request");
    return callRpc(db, "cancel_callback", { p_ticket: body.data.ticketId });
  }, "cancel callback");
}
