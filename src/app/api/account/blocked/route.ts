import { withSession } from "@/lib/handoff/route";
import { getBlockedUsers } from "@/lib/safety/service";

export async function GET() {
  return withSession([], getBlockedUsers, "blocked users");
}
