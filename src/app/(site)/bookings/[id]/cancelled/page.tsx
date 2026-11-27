import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PaymentStatusView } from "@/components/booking/payment-status";
import { PageContainer } from "@/components/layout/page-container";

export const metadata: Metadata = { title: "Payment not finished", robots: { index: false } };
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

/** Stripe Checkout cancel_url. Return to payment or change the booking while the hold lasts. */
export default async function BookingPaymentCancelledPage({ params }: Props) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  return (
    <PageContainer className="py-10">
      <PaymentStatusView bookingId={id} mode="cancelled" />
    </PageContainer>
  );
}
