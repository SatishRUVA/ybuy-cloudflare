import { z } from "zod";
import { BookingStatus } from "./schema";

const ActionSchema = z.object({
  kind: z.enum(["pickup", "extension", "return", "balance", "auction", "claim"]),
  bookingId: z.uuid().optional(),
  auctionId: z.uuid().optional(),
  listingId: z.uuid().optional(),
  title: z.string(),
  detail: z.string(),
  dueAt: z.string(),
}).refine((action) => action.kind === "auction" ? Boolean(action.auctionId && action.listingId) : Boolean(action.bookingId));

export const ActivityOverviewSchema = z.object({
  rentingNow: z.number().int().nonnegative(),
  lendingNow: z.number().int().nonnegative(),
  paidOutThisMonthCents: z.number().int(),
  monthStart: z.iso.date(),
  timeZone: z.string(),
  actions: z.array(ActionSchema).max(10),
  comingUp: z.array(z.object({
    bookingId: z.uuid(),
    role: z.enum(["renter", "owner"]),
    title: z.string(),
    photoPath: z.string().nullable(),
    status: BookingStatus,
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    amountCents: z.number().int(),
  })).max(5),
  unreadMessages: z.number().int().nonnegative(),
});

export type ActivityOverview = z.infer<typeof ActivityOverviewSchema>;
