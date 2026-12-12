import { withSession } from "@/lib/handoff/route";
import { blockUser, getBlockPreview, unblockUser } from "@/lib/safety/service";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], (db) => getBlockPreview(db, id), "block preview");
}

export async function POST(_request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], (db) => blockUser(db, id), "block user");
}

export async function DELETE(_request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], (db) => unblockUser(db, id), "unblock user");
}
