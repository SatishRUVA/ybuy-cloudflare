import { z } from "zod";

const Role = z.enum(["renter", "owner"]);
const Written = z.object({ rating: z.number().int(), body: z.string().nullable(), createdAt: z.string() });

/** `get_booking_review`: what the viewer may do and see for one booking. */
export const BookingReviewSchema = z.object({
  viewerRole: Role,
  subjectRole: Role,
  open: z.boolean(),
  windowEndsAt: z.string().nullable(),
  mine: Written.nullable(),
  otherSubmitted: z.boolean(),
  theirs: Written.nullable(),
  maxChars: z.number().int().positive(),
});
export type BookingReview = z.infer<typeof BookingReviewSchema>;

export const ReviewBodySchema = z.strictObject({
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().max(5000).optional(),
});

const Stat = z.object({ average: z.coerce.number().nullable(), count: z.number().int() });
export const ReviewListSchema = z.object({
  average: z.coerce.number().nullable(),
  count: z.number().int(),
  items: z.array(
    z.object({
      id: z.uuid(),
      rating: z.number().int(),
      body: z.string().nullable(),
      createdAt: z.string(),
      authorName: z.string(),
      role: Role,
      listingTitle: z.string().nullable(),
    }),
  ),
  ownerId: z.uuid().nullable(),
  owner: Stat.nullable(),
});
export type ReviewList = z.infer<typeof ReviewListSchema>;

export const PublicProfileSchema = z.object({
  id: z.uuid(),
  firstName: z.string().nullable(),
  lastInitial: z.string().nullable(),
  avatarPath: z.string().nullable(),
  city: z.string().nullable(),
  memberSince: z.string(),
  emailVerified: z.boolean(),
  liveListings: z.array(z.object({
    id: z.uuid(),
    title: z.string(),
    dailyRateCents: z.number().int(),
    area: z.string().nullable(),
    photoPath: z.string().nullable(),
  })),
  owner: Stat.nullable(),
  renter: Stat.nullable(),
});
export type PublicProfile = z.infer<typeof PublicProfileSchema>;
