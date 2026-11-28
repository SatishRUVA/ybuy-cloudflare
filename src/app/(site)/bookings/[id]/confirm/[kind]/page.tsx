import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { BankConfirmView } from "@/components/booking/bank-confirm";
import { PageContainer } from "@/components/layout/page-container";

export const metadata: Metadata = { title: "Confirm with your bank", robots: { index: false } };
export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ id: string; kind: string }>;
  searchParams: Promise<{ charge?: string; returned?: string }>;
};

/**
 * /bookings/[id]/confirm/hold and /bookings/[id]/confirm/fee?charge=<id>: the renter confirms a
 * security hold or a late-fee/damage charge their bank wants confirmed (Stripe-hosted 3-D Secure).
 */
export default async function BankConfirmPage({ params, searchParams }: Props) {
  const { id, kind } = await params;
  const { charge, returned } = await searchParams;
  if (!z.uuid().safeParse(id).success || (kind !== "hold" && kind !== "fee")) notFound();
  if (kind === "fee" && !z.uuid().safeParse(charge).success) notFound();
  return (
    <PageContainer className="py-10">
      <BankConfirmView bookingId={id} kind={kind} chargeId={kind === "fee" ? (charge ?? null) : null} returned={returned === "1"} />
    </PageContainer>
  );
}
