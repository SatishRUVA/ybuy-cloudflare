import { z } from "zod";

export const MessageSchema = z.object({
  id: z.number().int(),
  body: z.string(),
  redacted: z.boolean(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
  photoPath: z.string().nullable(),
  mine: z.boolean(),
  role: z.enum(["renter", "owner"]),
  senderName: z.string().nullable(),
});
export type ChatMessage = z.infer<typeof MessageSchema>;

export const ThreadSchema = z.object({
  threadId: z.uuid(),
  viewerRole: z.enum(["renter", "owner"]),
  otherRole: z.enum(["renter", "owner"]),
  otherName: z.string().nullable(),
  otherAvatarPath: z.string().nullable(),
  listingTitle: z.string().nullable(),
  listingPhotoPath: z.string().nullable(),
  bookingStatus: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  photoMaxBytes: z.number().int().positive(),
  messageMaxChars: z.number().int().positive(),
  otherUserId: z.uuid(),
  blocked: z.boolean(),
  blockedByViewer: z.boolean(),
  messages: z.array(MessageSchema),
  hasMore: z.boolean(),
});
export type Thread = z.infer<typeof ThreadSchema>;

export const InboxItemSchema = z.object({
  bookingId: z.uuid(),
  threadId: z.uuid(),
  listingTitle: z.string(),
  otherRole: z.enum(["renter", "owner"]),
  otherUserId: z.uuid(),
  otherName: z.string().nullable(),
  otherAvatarPath: z.string().nullable(),
  listingPhotoPath: z.string().nullable(),
  blocked: z.boolean(),
  lastAt: z.string().nullable(),
  lastBody: z.string().nullable(),
  lastMine: z.boolean().nullable(),
  unread: z.number().int(),
});
export type InboxItem = z.infer<typeof InboxItemSchema>;

export const SendBodySchema = z.union([
  z.strictObject({ body: z.string().min(1).max(10000) }),
  z.strictObject({ photoPath: z.string().min(1).max(1000) }),
]);
export const ReportBodySchema = z.strictObject({ reason: z.string().trim().min(1).max(1000) });

export const UnreadSchema = z.object({
  messages: z.number().int().nonnegative(),
  notifications: z.number().int().nonnegative(),
});

export const NotificationSchema = z.object({
  id: z.number().int(),
  type: z.string(),
  bookingId: z.uuid().nullable(),
  title: z.string(),
  body: z.string(),
  listingTitle: z.string().nullable(),
  href: z.string().nullable().optional(),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type NotificationItem = z.infer<typeof NotificationSchema>;
export const NotificationListSchema = z.object({ items: z.array(NotificationSchema) });

export const PreferenceSchema = z.object({
  type: z.string(),
  label: z.string(),
  description: z.string(),
  critical: z.boolean(),
  inApp: z.boolean(),
  email: z.boolean(),
});
export type Preference = z.infer<typeof PreferenceSchema>;
