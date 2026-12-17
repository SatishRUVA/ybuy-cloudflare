import { z } from "zod";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

type Db = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

/** One of the caller's support requests, as customer_help() returns it. */
export const SupportRequestSchema = z.object({
  id: z.uuid(),
  publicCode: z.string().nullable(),
  topic: z.string(),
  kind: z.enum(["contact", "problem", "callback", "dispute", "chargeback", "safety"]),
  status: z.enum(["open", "waiting", "closed", "resolved"]),
  replyBy: z.string().nullable().optional(),
  message: z.string(),
  createdAt: z.string(),
});
export type SupportRequest = z.infer<typeof SupportRequestSchema>;

/** A booking dispute the caller is a party to, as customer_help() returns it. */
export const DisputeCaseSchema = z.object({
  id: z.uuid(),
  publicCode: z.string(),
  bookingCode: z.string().nullable(),
  subject: z.string(),
  stage: z.string(),
  respondBy: z.string().nullable(),
  createdAt: z.string(),
});
export type DisputeCase = z.infer<typeof DisputeCaseSchema>;

const HelpSchema = z.object({ tickets: z.array(z.unknown()), disputes: z.array(z.unknown()) });
const valid = <T,>(schema: z.ZodType<T>, rows: unknown[]) =>
  rows.flatMap((r) => {
    const p = schema.safeParse(r);
    return p.success ? [p.data] : [];
  });

/** The caller's support requests and dispute cases; null when unavailable. */
export async function loadCustomerHelp(db: Db): Promise<{ tickets: SupportRequest[]; disputes: DisputeCase[] } | null> {
  const { data, error } = await db.rpc("customer_help", {});
  if (error) {
    console.error("[help] requests unavailable", error.message);
    return null;
  }
  const parsed = HelpSchema.safeParse(data);
  if (!parsed.success) return null;
  return { tickets: valid(SupportRequestSchema, parsed.data.tickets), disputes: valid(DisputeCaseSchema, parsed.data.disputes) };
}

export const REQUEST_STATUS: Record<SupportRequest["status"], { label: string; tone: "warning" | "info" | "success" | "neutral" }> = {
  open: { label: "Open", tone: "info" },
  waiting: { label: "Waiting on you", tone: "warning" },
  resolved: { label: "Resolved", tone: "success" },
  closed: { label: "Closed", tone: "neutral" },
};

export const REQUEST_KIND: Record<SupportRequest["kind"], string> = {
  contact: "Question",
  problem: "Booking problem",
  callback: "Call back",
  dispute: "Dispute",
  chargeback: "Chargeback",
  safety: "Safety",
};
