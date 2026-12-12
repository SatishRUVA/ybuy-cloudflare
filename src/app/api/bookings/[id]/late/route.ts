import { z } from "zod";
import { readBody, withSession } from "@/lib/handoff/route";
import { callRpc, HandoffError } from "@/lib/handoff/service";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.strictObject({ minutes: z.number().int(), note: z.string().trim().optional() });

export async function GET(_request: Request, { params }: Ctx) {
  const { id } = await params;
  return withSession([id], (db) => callRpc(db, "running_late_options", { target: id }), "running-late-options");
}

export async function POST(request: Request, { params }: Ctx) {
  const { id } = await params;
  return withSession([id], async (db) => {
    const body = Body.safeParse(await readBody(request));
    if (!body.success) throw new HandoffError("invalid_request");
    return callRpc(db, "send_running_late", {
      target: id, p_minutes: body.data.minutes, p_note: body.data.note ?? null,
    });
  }, "running-late");
}
