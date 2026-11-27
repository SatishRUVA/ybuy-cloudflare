import { z } from "zod";
import { HandoffError } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { getPreferences, setPreference } from "@/lib/messaging/service";

/** GET /api/me/notification-preferences → the types with the caller's effective settings. */
export async function GET() {
  return withSession([], async (db) => ({ items: await getPreferences(db) }), "preferences read");
}

const PutSchema = z.strictObject({ type: z.string().regex(/^[a-z_]{3,40}$/), inApp: z.boolean() });

/** PUT /api/me/notification-preferences { type, inApp } → updated list. Critical types are locked (422). */
export async function PUT(request: Request) {
  return withSession(
    [],
    async (db) => {
      const parsed = PutSchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_request");
      await setPreference(db, parsed.data.type, parsed.data.inApp);
      return { items: await getPreferences(db) };
    },
    "preferences write",
  );
}
