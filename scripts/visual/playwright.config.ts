import { defineConfig, devices } from "@playwright/test";
import base from "../../playwright.config";

/**
 * Side-by-side screenshots of the listing prototype and the app (docs/screenshots/wizard-vs-prototype).
 * Not part of the e2e suite. Uses the e2e servers (mock Supabase + the `pnpm build:e2e` build), so:
 *   pnpm build:e2e && cross-env NEXT_DIST_DIR=.next-e2e playwright test -c scripts/visual/playwright.config.ts
 */
export default defineConfig({
  testDir: ".",
  workers: 1,
  timeout: 240_000,
  reporter: [["line"]],
  use: { ...devices["Desktop Chrome"], baseURL: "http://127.0.0.1:3100" },
  // Same servers as the e2e suite, started from the repo root.
  webServer: [base.webServer ?? []].flat().map((s) => ({ ...s, cwd: "../.." })),
});
