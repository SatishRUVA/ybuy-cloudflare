import { z } from "zod";

export const ReportReasonSchema = z.enum([
  "scam_fraud",
  "unsafe_or_banned_item",
  "harassment",
  "not_as_described",
  "uses_my_photos",
  "other",
]);

export const ReportSchema = z.discriminatedUnion("target_type", [
  z.strictObject({ target_type: z.literal("person"), target_id: z.uuid(), reason: ReportReasonSchema, details: z.string().trim().max(1000).optional() }),
  z.strictObject({ target_type: z.literal("listing"), target_id: z.uuid(), reason: ReportReasonSchema, details: z.string().trim().max(1000).optional() }),
  z.strictObject({ target_type: z.literal("message"), target_id: z.string().regex(/^[1-9]\d{0,14}$/), reason: ReportReasonSchema, details: z.string().trim().max(1000).optional() }),
]);
export type Report = z.infer<typeof ReportSchema>;

export const BlockPreviewSchema = z.object({
  blockedByViewer: z.boolean(),
  bookings: z.array(z.object({ id: z.uuid(), listingTitle: z.string() })),
});
export type BlockPreview = z.infer<typeof BlockPreviewSchema>;

export const BlockedUsersSchema = z.array(z.object({
  id: z.uuid(),
  firstName: z.string().nullable(),
  lastInitial: z.string().nullable(),
  avatarPath: z.string().nullable(),
}));
export type BlockedUsers = z.infer<typeof BlockedUsersSchema>;
