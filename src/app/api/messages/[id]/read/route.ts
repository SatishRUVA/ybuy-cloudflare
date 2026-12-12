import { withSession } from "@/lib/handoff/route";
import { markMessageThreadRead } from "@/lib/messaging/service";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(_request: Request, { params }: Ctx) {
  const { id } = await params;
  return withSession([id], async (db) => {
    await markMessageThreadRead(db, id);
    return { ok: true };
  }, "mark message thread read");
}
