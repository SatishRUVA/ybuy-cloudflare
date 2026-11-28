import { z } from "zod";

export const RequestInputSchema = z.strictObject({
  title: z.string().trim().min(3).max(80),
  description: z.string().trim().max(5000).optional(),
  category: z
    .string()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    .max(60)
    .optional(),
  zip: z
    .string()
    .regex(/^\d{5}$/)
    .optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
});

export const ReplyInputSchema = z.strictObject({
  listingId: z.uuid(),
  message: z.string().trim().max(2000).optional(),
});

const Common = {
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  category: z.string().nullable(),
  neededFrom: z.string().nullable(),
  neededTo: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
};

export const NearbyRequestsSchema = z.object({
  radiusMiles: z.number(),
  items: z.array(
    z.object({
      ...Common,
      requesterName: z.string(),
      miles: z.coerce.number(),
      replied: z.boolean(),
      replyCount: z.number().int(),
    }),
  ),
});
export type NearbyRequest = z.infer<typeof NearbyRequestsSchema>["items"][number];

export const MyRequestsSchema = z.object({
  items: z.array(
    z.object({
      ...Common,
      zip: z.string(),
      status: z.enum(["open", "closed", "expired"]),
      replies: z.array(
        z.object({
          id: z.uuid(),
          listingId: z.uuid(),
          listingTitle: z.string(),
          message: z.string().nullable(),
          ownerName: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
  ),
});
export type MyRequest = z.infer<typeof MyRequestsSchema>["items"][number];
