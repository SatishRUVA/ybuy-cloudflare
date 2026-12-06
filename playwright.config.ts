import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.PORT ?? 3100);
const MOCK_PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 55321);

/**
 * E2E runs against a production build made by `pnpm build:e2e`, which points the app at the
 * in-memory Supabase mock (e2e/mock-supabase/server.mjs). Run: `pnpm build:e2e && pnpm test:e2e`.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1, // tests share the mock's in-memory state
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  projects: [
    {
      name: "mobile-390",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 390, height: 844 },
        // Default to the configured centre so the declined-location prompt stays out of tests.
        permissions: ["geolocation"],
        geolocation: { latitude: 41.2565, longitude: -95.9345 },
      },
    },
    {
      name: "desktop-1280",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
        permissions: ["geolocation"],
        geolocation: { latitude: 41.2565, longitude: -95.9345 },
      },
    },
  ],
  webServer: [
    {
      command: `node e2e/mock-supabase/server.mjs`,
      url: `http://127.0.0.1:${MOCK_PORT}/__mock/health`,
      reuseExistingServer: !process.env.CI,
      env: {
        MOCK_SUPABASE_PORT: String(MOCK_PORT),
        MOCK_SERVICE_ROLE_KEY: "mock-service-role-key",
        MOCK_APP_URL: `http://127.0.0.1:${PORT}`,
        MOCK_STRIPE_WEBHOOK_SECRET: "whsec_mock",
      },
    },
    {
      command: `pnpm start -p ${PORT}`,
      url: `http://127.0.0.1:${PORT}`,
      reuseExistingServer: !process.env.CI,
      env: {
        SUPABASE_SERVICE_ROLE_KEY: "mock-service-role-key",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
        // Stripe is mocked by the same server (API + hosted checkout + signed webhooks).
        STRIPE_SECRET_KEY: "sk_test_mock",
        STRIPE_WEBHOOK_SECRET: "whsec_mock",
        STRIPE_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
        // The AI listing draft is mocked by the same server (OpenRouter chat completions).
        OPENROUTER_API_KEY: "or_mock",
        OPENROUTER_API_BASE: `http://127.0.0.1:${MOCK_PORT}/api/v1`,
        // Google address suggestions are mocked by the same server (Places API New).
        GOOGLE_MAPS_API_KEY: "g_mock",
        GOOGLE_PLACES_API_BASE: `http://127.0.0.1:${MOCK_PORT}`,
        // Location fallback for visitors who decline the browser prompt (stands in for the IP headers).
        DEV_GEO_ZIP: "68102",
        DEV_GEO_CITY: "Omaha",
        NO_PROXY: "127.0.0.1,localhost",
        no_proxy: "127.0.0.1,localhost",
      },
    },
  ],
});
