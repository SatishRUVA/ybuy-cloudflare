import "server-only";
import { z } from "zod";
import { callRpc } from "@/lib/handoff/service";
import type { RpcClient } from "@/lib/search/service";
import {
  InboxItemSchema,
  MessageSchema,
  NotificationListSchema,
  PreferenceSchema,
  ThreadSchema,
  UnreadSchema,
} from "./schema";

/** Phase 8b reads and writes. Every rule (party, rate limit, redaction) lives in the database. */
export const listMessages = async (db: RpcClient, bookingId: string, before?: number) =>
  ThreadSchema.parse(await callRpc(db, "list_messages", { target: bookingId, p_before: before ?? null, p_limit: 50 }));

export const sendMessage = async (db: RpcClient, bookingId: string, body: string) =>
  MessageSchema.parse(await callRpc(db, "send_message", { target: bookingId, p_body: body }));

export const sendMessagePhoto = async (db: RpcClient, bookingId: string, photoPath: string) =>
  MessageSchema.parse(await callRpc(db, "send_message_photo", { target: bookingId, p_path: photoPath }));

export const markMessageThreadRead = async (db: RpcClient, threadId: string) => {
  await callRpc(db, "mark_message_thread_read", { p_thread: threadId });
};

export const markThreadRead = async (db: RpcClient, bookingId: string) => {
  await callRpc(db, "mark_thread_read", { target: bookingId });
};

export const reportMessage = async (db: RpcClient, messageId: number, reason: string) => {
  await callRpc(db, "report_message", { p_message: messageId, p_reason: reason });
};

export const listThreads = async (db: RpcClient) =>
  z.array(InboxItemSchema).parse(await callRpc(db, "list_threads", { p_limit: 30 }));

export const getUnread = async (db: RpcClient) => UnreadSchema.parse(await callRpc(db, "get_viewer_unread", {}));

export const listNotifications = async (db: RpcClient, before?: number) =>
  NotificationListSchema.parse(await callRpc(db, "list_notifications", { p_limit: 30, p_before: before ?? null }));

export const markNotificationsRead = async (db: RpcClient, ids?: number[]) =>
  z.number().parse(await callRpc(db, "mark_notifications_read", { p_ids: ids ?? null }));

export const getPreferences = async (db: RpcClient) =>
  z.array(PreferenceSchema).parse(await callRpc(db, "get_notification_preferences", {}));

export const setPreference = async (db: RpcClient, type: string, inApp: boolean) => {
  await callRpc(db, "set_notification_preference", { p_type: type, p_in_app: inApp });
};
