import { HandoffError } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { RequestInputSchema } from "@/lib/requests/schema";
import { createRequest, listMyRequests, listNearbyRequests } from "@/lib/requests/service";

/** GET /api/requests?scope=nearby|mine&zip= → requests. 200 · 401 · 422 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const scope = url.searchParams.get("scope") ?? "nearby";
  const zip = url.searchParams.get("zip") ?? undefined;
  return withSession(
    [],
    async (db) => {
      if (scope === "mine") return listMyRequests(db);
      if (scope !== "nearby" || (zip !== undefined && !/^\d{5}$/.test(zip))) throw new HandoffError("invalid_request");
      return listNearbyRequests(db, zip);
    },
    "requests list",
  );
}

/** POST /api/requests { title, description?, category?, zip?, from?, to? } → { id, expiresAt }. 200 · 401 · 422 · 429 */
export async function POST(request: Request) {
  return withSession(
    [],
    async (db) => {
      const parsed = RequestInputSchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_request");
      return createRequest(db, parsed.data);
    },
    "request create",
  );
}
