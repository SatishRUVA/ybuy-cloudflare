import "server-only";

/**
 * Server-only secrets. `server-only` makes any import from a Client Component a build error, so
 * the service-role key can never be bundled for the browser. On Vercel set it as a Sensitive
 * environment variable (locally: `.env.local`).
 */
export function getServiceRoleKey(): string | undefined {
  return read("SUPABASE_SERVICE_ROLE_KEY");
}

function read(name: string): string | undefined {
  const value = process.env[name];
  return value && value.length > 0 ? value : undefined;
}

/** Stripe and email settings (all server-only). Missing values disable the feature. */
export function getPaymentsEnv() {
  return {
    stripeSecretKey: read("STRIPE_SECRET_KEY"),
    stripeWebhookSecret: read("STRIPE_WEBHOOK_SECRET"),
    // Signing secret of the separate Connect webhook endpoint (/api/stripe/connect-webhook).
    stripeConnectWebhookSecret: read("STRIPE_CONNECT_WEBHOOK_SECRET"),
    // Card-only Payment Method Configuration (pmc_...): cards, Apple Pay, Google Pay.
    stripePaymentMethodConfig: read("STRIPE_PAYMENT_METHOD_CONFIG"),
    // Test-only override (e2e Stripe mock), e.g. http://127.0.0.1:55321
    stripeApiBase: read("STRIPE_API_BASE"),
    resendApiKey: read("RESEND_API_KEY"),
    // Placeholder until the sending domain is verified in Resend; set EMAIL_FROM then (docs/payments-setup.md).
    emailFrom: read("EMAIL_FROM") ?? "YBuy <bookings@ybuy.app>",
    cronSecret: read("CRON_SECRET"),
  };
}

/** AI listing drafts via OpenRouter (server-only). Without a key the draft step falls back to manual entry. */
export function getAiEnv() {
  return {
    openrouterApiKey: read('OPENROUTER_API_KEY'),
    // Test-only override (e2e AI mock), e.g. http://127.0.0.1:55321/api/v1
    openrouterApiBase: read('OPENROUTER_API_BASE') ?? 'https://openrouter.ai/api/v1',
  };
}

/** Google Places API (New) for address autocomplete (server-only). Without a key, fields stay plain text inputs. */
export function getPlacesEnv() {
  return {
    googleMapsApiKey: read("GOOGLE_MAPS_API_KEY"),
    // Test-only override (e2e Google mock), e.g. http://127.0.0.1:55321/google
    googlePlacesApiBase: read("GOOGLE_PLACES_API_BASE") ?? "https://places.googleapis.com",
  };
}
