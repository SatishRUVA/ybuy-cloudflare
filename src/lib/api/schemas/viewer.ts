import { z } from "zod";
import { AccountModeSchema } from "./profile";

export const SignedInViewerSchema = z.object({
  status: z.literal("signed-in"),
  user: z.object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    avatarUrl: z.string().nullable(),
  }),
  mode: AccountModeSchema,
  onboardingComplete: z.boolean(),
  unread: z.object({
    messages: z.number().int().nonnegative(),
    notifications: z.number().int().nonnegative(),
  }),
  /** Phase 9d: open renter balances (server amount), 0 when none. */
  unpaidBalanceCents: z.number().int().nonnegative().default(0),
});

export const ViewerSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("signed-out") }),
  SignedInViewerSchema,
]);

export type Viewer = z.infer<typeof ViewerSchema>;
export type SignedInViewer = z.infer<typeof SignedInViewerSchema>;
