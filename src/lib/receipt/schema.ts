import { z } from "zod";

const cents = z.number().int().nonnegative();

export const ReceiptSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable(),
  item: z.string(),
  ownerName: z.string(),
  startDate: z.iso.date(),
  endDate: z.iso.date(),
  paidAt: z.string().nullable(),
  cardLast4: z.string().regex(/^\d{4}$/).nullable(),
  breakdown: z.object({
    rentalCents: cents,
    discountCents: cents,
    serviceFeeCents: cents,
    deliveryCents: cents,
    installationCents: cents,
    protectionCents: cents,
    taxCents: cents,
    totalCents: cents,
  }),
  holdCents: cents,
  holdCaptured: z.boolean(),
  extensions: z.array(z.object({
    id: z.uuid(),
    originalEndDate: z.iso.date(),
    newEndDate: z.iso.date(),
    rentalCents: cents,
    serviceFeeCents: cents,
    totalCents: cents,
    chargeClass: z.enum(["zero", "waived", "charge"]),
  })),
  refunds: z.array(z.object({
    id: z.uuid(),
    amountCents: cents,
    status: z.enum(["created", "pending"]),
  })),
  balancePayments: z.array(z.object({
    id: z.uuid(),
    amountCents: z.number().int(),
    createdAt: z.string(),
  })),
});

export type Receipt = z.infer<typeof ReceiptSchema>;
