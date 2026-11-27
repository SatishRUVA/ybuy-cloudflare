import "server-only";
import Stripe from "stripe";
import { getPaymentsEnv } from "@/lib/env.server";

let cached: { key: string; client: Stripe } | null = null;

/**
 * Stripe client on the platform account, using fetch so it runs on Cloudflare Workers.
 * Returns null when STRIPE_SECRET_KEY isn't set. STRIPE_API_BASE points it at the e2e mock.
 */
export function getStripe(): Stripe | null {
  const env = getPaymentsEnv();
  if (!env.stripeSecretKey) return null;
  if (cached?.key === env.stripeSecretKey) return cached.client;
  const base = env.stripeApiBase ? new URL(env.stripeApiBase) : null;
  const client = new Stripe(env.stripeSecretKey, {
    httpClient: Stripe.createFetchHttpClient(),
    maxNetworkRetries: 2,
    timeout: 20_000,
    telemetry: false,
    ...(base
      ? {
          host: base.hostname,
          port: base.port || (base.protocol === "http:" ? 80 : 443),
          protocol: base.protocol === "http:" ? ("http" as const) : ("https" as const),
        }
      : {}),
  });
  cached = { key: env.stripeSecretKey, client };
  return client;
}

export const stripeCrypto = Stripe.createSubtleCryptoProvider();
