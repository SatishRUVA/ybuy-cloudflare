import { readBody, withSession } from "@/lib/handoff/route";
import { HandoffError } from "@/lib/handoff/service";
import { ReportSchema } from "@/lib/safety/schema";
import { submitSafetyReport } from "@/lib/safety/service";

export async function POST(request: Request) {
  return withSession([], async (db) => {
    const report = ReportSchema.safeParse(await readBody(request));
    if (!report.success) throw new HandoffError("invalid_request");
    return submitSafetyReport(db, report.data);
  }, "safety report");
}
