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
  cardBrand: z.string().nullable(),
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
  unconfirmedExtensionPayments: z.array(z.object({
    id: z.uuid(),
    refundId: z.uuid(),
    amountCents: cents,
  })),
  charges: z.array(z.object({
    id: z.uuid(),
    kind: z.enum(["late_fee", "damage"]),
    amountCents: cents,
    fromHoldCents: cents,
    cardCents: cents,
  })),
  refunds: z.array(z.object({
    id: z.uuid(),
    amountCents: cents,
    status: z.enum(["created", "pending"]),
    kind: z.enum(["booking", "extension", "charge", "hold", "other"]),
    unconfirmedExtension: z.boolean(),
  })),
  balancePayments: z.array(z.object({
    id: z.uuid(),
    amountCents: z.number().int(),
    createdAt: z.string(),
  })),
  totalPaidCents: z.number().int(),
});

export type Receipt = z.infer<typeof ReceiptSchema>;

export const PaidReceiptPageSchema = z.object({
  items: z.array(
    z.object({
      id: z.uuid(),
      publicCode: z.string().nullable(),
      item: z.string(),
      startDate: z.iso.date(),
      endDate: z.iso.date(),
      paidAt: z.iso.datetime(),
    }),
  ),
  page: z.number().int().positive(),
  pageSize: z.literal(20),
  total: z.number().int().nonnegative(),
});

export type PaidReceiptPage = z.infer<typeof PaidReceiptPageSchema>;
