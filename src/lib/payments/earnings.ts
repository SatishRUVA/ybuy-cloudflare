import { z } from "zod";

/** Owner earnings (Phase 9b): every amount comes from owner_earnings_summary / _bookings. */
export const EarningsTabSchema = z.enum(["pending", "scheduled", "paid", "on_hold"]);
export type EarningsTab = z.infer<typeof EarningsTabSchema>;

export const EarningsSummarySchema = z.object({
  pendingCents: z.number().int(),
  scheduledCents: z.number().int(),
  nextEligibleAt: z.string().nullable(),
  accruingCents: z.number().int(),
  onHoldCents: z.number().int(),
  paidCents: z.number().int(),
  paidLast30Cents: z.number().int(),
  deductionsCents: z.number().int(),
  payoutsEnabled: z.boolean(),
  cancelReview: z.boolean(),
});
export type EarningsSummary = z.infer<typeof EarningsSummarySchema>;

export const EarningsRowSchema = z.object({
  bookingId: z.uuid(),
  title: z.string(),
  startDate: z.string(),
  endDate: z.string(),
  renterFirstName: z.string().nullable(),
  grossCents: z.number().int(),
  refundsCents: z.number().int(),
  lateFeeCents: z.number().int(),
  damageCents: z.number().int(),
  waiverCents: z.number().int(),
  stripeFeesCents: z.number().int(),
  deductionsCents: z.number().int(),
  reversedCents: z.number().int(),
  netCents: z.number().int(),
  status: z.string(),
  bookingStatus: z.string(),
  eligibleAt: z.string().nullable(),
  transferredAt: z.string().nullable(),
});
export type EarningsRow = z.infer<typeof EarningsRowSchema>;

export const EarningsDeductionSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["cancellation_fee", "chargeback_recovery", "renter_balance_offset", "refund_recovery"]),
  bookingId: z.uuid().nullable(),
  amountCents: z.number().int(),
  remainingCents: z.number().int(),
  note: z.string().nullable(),
  createdAt: z.string(),
});
export type EarningsDeduction = z.infer<typeof EarningsDeductionSchema>;

export const EarningsPageSchema = z.object({
  tab: EarningsTabSchema,
  page: z.number().int().positive(),
  pageSize: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  rows: z.array(EarningsRowSchema),
  deductions: z.array(EarningsDeductionSchema),
});
export type EarningsPage = z.infer<typeof EarningsPageSchema>;

export const EarningsResponseSchema = z.object({
  summary: EarningsSummarySchema,
  page: EarningsPageSchema,
});
export type EarningsResponse = z.infer<typeof EarningsResponseSchema>;
