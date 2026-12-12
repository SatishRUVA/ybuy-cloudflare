import "server-only";
import { callRpc } from "@/lib/handoff/service";
import type { RpcClient } from "@/lib/search/service";
import { BlockedUsersSchema, BlockPreviewSchema, type Report } from "./schema";

export const getBlockPreview = async (db: RpcClient, userId: string) =>
  BlockPreviewSchema.parse(await callRpc(db, "blocked_pair_bookings", { p_user: userId }));

export const blockUser = async (db: RpcClient, userId: string) =>
  BlockPreviewSchema.parse(await callRpc(db, "block_user", { p_user: userId }));

export const unblockUser = async (db: RpcClient, userId: string) => {
  await callRpc(db, "unblock_user", { p_user: userId });
  return { ok: true };
};

export const getBlockedUsers = async (db: RpcClient) =>
  BlockedUsersSchema.parse(await callRpc(db, "my_blocked_users", {}));

export const submitSafetyReport = async (db: RpcClient, report: Report) => {
  await callRpc(db, "report_user", {
    p_target_type: report.target_type,
    p_target_id: report.target_id,
    p_reason: report.reason,
    p_details: report.details ?? null,
  });
  return { ok: true };
};
