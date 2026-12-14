import { NextResponse } from "next/server";
import { z } from "zod";
import { publicEnv } from "@/lib/env";
import { getPaymentsEnv } from "@/lib/env.server";
import { ExtensionCheckoutError, startExtensionCheckout } from "@/lib/payments/extensions";
import { getStripe } from "@/lib/payments/stripe";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });
const BodySchema = z.strictObject({ extensionId: z.uuid() });
const SessionMinutesSchema = z.number().int().min(30).max(1440);

type Context = { params: Promise<{ id: string }> };

/** POST /api/bookings/:id/extension/checkout → Checkout URL for the renter's pending extension. */
export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "extension_not_found", message: "We couldn't find this extension." }, 404);
  }
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ error: "invalid_request", message: "Check your request and try again." }, 422);
  }
  const body = BodySchema.safeParse(raw);
  if (!body.success) {
    return json({ error: "invalid_request", message: "Check your request and try again." }, 422);
  }

  const reader = await getSupabaseServerClient();
  if (!reader) return json({ error: "payments_unavailable", message: "Payment is temporarily unavailable." }, 503);
  const { data: { user } } = await reader.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in to pay." }, 401);

  const stripe = getStripe();
  const configClient = getSupabaseAnonClient();
  if (!stripe || !configClient) {
    return json({ error: "payments_unavailable", message: "Payment is temporarily unavailable." }, 503);
  }
  const { data: config, error: configError } = await configClient
    .from("platform_config")
    .select("checkout_session_minutes")
    .maybeSingle();
  const sessionMinutes = SessionMinutesSchema.safeParse(config?.checkout_session_minutes);
  if (configError || !sessionMinutes.success) {
    console.error("[extensions] checkout config unavailable", { error: configError?.message });
    return json({ error: "payments_unavailable", message: "Payment is temporarily unavailable." }, 503);
  }

  try {
    const result = await startExtensionCheckout(
      { db: reader, stripe },
      id,
      body.data.extensionId,
      {
        siteUrl: publicEnv.NEXT_PUBLIC_SITE_URL ?? new URL(request.url).origin,
        sessionMinutes: sessionMinutes.data,
        paymentMethodConfig: getPaymentsEnv().stripePaymentMethodConfig,
      },
    );
    console.info("[extensions] checkout", { bookingId: id, extensionId: body.data.extensionId, renterId: user.id });
    return json(result);
  } catch (err) {
    if (err instanceof ExtensionCheckoutError) return json(err.toBody(), err.status);
    console.error("[extensions] checkout failed", { bookingId: id, extensionId: body.data.extensionId, err });
    return json({ error: "checkout_failed", message: "We couldn't open payment. Try again." }, 502);
  }
}
