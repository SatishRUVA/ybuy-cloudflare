import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PaymentStatusView } from "@/components/booking/payment-status";
import { PageContainer } from "@/components/layout/page-container";

export const metadata: Metadata = { title: "Booking payment", robots: { index: false } };
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

/** Stripe Checkout success_url. Shows status and polls until the webhook confirms. */
export default async function BookingPaymentSuccessPage({ params }: Props) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  return (
    <PageContainer className="py-10">
      <PaymentStatusView bookingId={id} mode="success" />
    </PageContainer>
  );
}
