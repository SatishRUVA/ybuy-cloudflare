import { z } from "zod";

export const ExtensionWindowSchema = z.object({
  start: z.iso.datetime({ offset: true }),
  end: z.iso.datetime({ offset: true }),
  deliverySlotId: z.uuid().nullable(),
  full: z.boolean(),
  sameTime: z.boolean().nullable(),
});

export const ExtensionQuoteSchema = z.object({
  newEndDate: z.iso.date(),
  extraDays: z.number().int().positive(),
  rentalCents: z.number().int().nonnegative(),
  serviceFeeCents: z.number().int().nonnegative(),
  totalCents: z.number().int().nonnegative(),
  chargeCents: z.number().int().nonnegative(),
  waivedCents: z.number().int().nonnegative(),
  chargeClass: z.enum(["zero", "waived", "charge"]),
  approvalRequired: z.boolean(),
  timezone: z.string().min(1),
  windows: z.array(ExtensionWindowSchema),
});

export const ExtensionRequestSchema = z.strictObject({
  newEndDate: z.iso.date(),
  pickupSlot: z.iso.datetime({ offset: true }).nullable(),
  deliverySlotId: z.uuid().nullable(),
  expectedTotalCents: z.number().int().nonnegative(),
}).refine((value) => (value.pickupSlot === null) !== (value.deliverySlotId === null));

export const PendingExtensionSchema = z.object({
  id: z.uuid(),
  newEndDate: z.iso.date(),
  expiresAt: z.iso.datetime({ offset: true }),
  totalCents: z.number().int().nonnegative(),
  chargeClass: z.enum(["zero", "waived", "charge"]),
  approvalRequired: z.boolean(),
  approved: z.boolean(),
  /** Set only for the renter while an unpaid Checkout is still open. */
  checkoutSessionId: z.string().nullable(),
  checkoutExpiresAt: z.iso.datetime({ offset: true }).nullable(),
});

/** The GET response is the RPC result as-is. */
export const PendingExtensionResponseSchema = PendingExtensionSchema;

export const ExtensionSubmissionSchema = z.object({
  id: z.uuid(),
  status: z.enum(["pending", "confirmed"]),
});

export const ExtensionCheckoutResponseSchema = z.object({ url: z.url() });

export type ExtensionQuote = z.infer<typeof ExtensionQuoteSchema>;
export type PendingExtension = z.infer<typeof PendingExtensionSchema>;
export type PendingExtensionResponse = z.infer<typeof PendingExtensionResponseSchema>;
