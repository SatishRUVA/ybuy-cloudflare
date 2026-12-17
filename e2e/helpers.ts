import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { deflateSync } from "node:zlib";

export const MOCK = `http://127.0.0.1:${process.env.MOCK_SUPABASE_PORT ?? 55321}`;

const turnstileMocked = new WeakSet<Page>();
export async function mockTurnstile(page: Page) {
  if (turnstileMocked.has(page)) return;
  turnstileMocked.add(page);
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js*", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: `window.turnstile = {
        render(element, options) {
          setTimeout(() => { options.callback("XXXX.DUMMY.TOKEN.XXXX"); element.dataset.turnstileReady = "true"; }, 0);
          return "mock-widget";
        },
        remove() {}
      };
      window.onloadTurnstileCallback();`,
    }),
  );
}

export async function waitForTurnstile(page: Page) {
  await expect(page.locator("[data-turnstile-ready=true]")).toBeVisible();
}

export type Scenario = {
  outcome?: "success" | "cancel" | "no_email" | "duplicate" | "unverified";
  email?: string;
  name?: string;
};

export async function resetMock(request: APIRequestContext) {
  await request.post(`${MOCK}/__mock/reset`);
}

export async function setScenario(request: APIRequestContext, scenario: Scenario) {
  await request.post(`${MOCK}/__mock/scenario`, { data: scenario });
}

export async function seedUser(
  request: APIRequestContext,
  user: { email: string; name?: string; onboarded?: boolean; provider?: string },
) {
  const res = await request.post(`${MOCK}/__mock/seed-user`, { data: user });
  return (await res.json()) as { id: string };
}

export async function lastEmail(request: APIRequestContext, to: string) {
  const res = await request.get(`${MOCK}/__mock/last-email?to=${encodeURIComponent(to)}`);
  expect(res.ok()).toBe(true);
  return (await res.json()) as {
    token: string;
    token_hash: string;
    type: string;
    redirect_to: string;
  };
}

export async function mockState(request: APIRequestContext) {
  const res = await request.get(`${MOCK}/__mock/state`);
  return (await res.json()) as {
    users: { id: string; email: string }[];
    profiles: {
      id: string;
      active_mode: string;
      avatar_path: string | null;
      onboarding_completed_at: string | null;
      owner_enabled_at: string | null;
    }[];
    deleted: string[];
    objects: string[];
  };
}

/** Wait until the client has hydrated and the session-aware header has resolved. */
export async function waitForHeader(page: Page) {
  const banner = page.getByRole("banner");
  // Listing wizard, live and bidding screens replace the site header with their own bar.
  const wizardBar = page.locator("[data-wizard-frame] header");
  await expect(
    banner
      .getByRole("link", { name: "Sign in" })
      .or(banner.getByRole("button", { name: /Account menu/ }))
      .or(wizardBar.getByRole("link", { name: "YBuy" })),
  ).toBeVisible();
}

export async function gotoHydrated(page: Page, path: string) {
  await mockTurnstile(page);
  await page.goto(path);
  await waitForHeader(page);
  if (path.startsWith("/sign-in")) await waitForTurnstile(page);
}

/** Full passwordless sign-in through the UI using the emailed 6-digit code. */
export async function signInWithEmailCode(
  page: Page,
  request: APIRequestContext,
  email: string,
  next?: string,
) {
  await mockTurnstile(page);
  await page.goto(next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in");
  await waitForTurnstile(page);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("Check your inbox")).toBeVisible();
  const mail = await lastEmail(request, email);
  await page.getByLabel("6-digit code").fill(mail.token);
  await page.getByRole("button", { name: "Verify code" }).click();
  // Wait for the post-sign-in redirect to land; otherwise it can abort or overwrite the test's next
  // navigation (the sign-in page's own header already satisfies waitForHeader).
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in") && !u.pathname.startsWith("/auth"));
}

/** Full staff sign-in: seeded email code, then TOTP enrolment or reuse. */
export async function signInStaff(
  page: Page,
  request: APIRequestContext,
  email: string,
  portal: "support" | "supervisor" | "admin" | "control" = "admin",
) {
  const label = { support: "Support agent", supervisor: "Support supervisor", admin: "Admin", control: "Admin" }[portal];
  const home = `/${portal}`;
  await mockTurnstile(page);
  await page.goto(`${home}/sign-in`);
  await waitForTurnstile(page);
  await page.getByLabel(`${label} email`).fill(email);
  await page.getByRole("button", { name: "Send sign-in email" }).click();
  const mail = await lastEmail(request, email);
  await page.getByLabel("Email code").fill(mail.token);
  await page.getByRole("button", { name: "Continue" }).click();
  const otp = page.getByLabel("Authenticator code");
  await expect(otp).toBeVisible();
  // The mock accepts any six digits, including during first-time enrolment.
  await otp.fill("123456");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL((u) => u.pathname.startsWith(home) && !u.pathname.endsWith("/sign-in"));
}

/** A solid-colour PNG of the given size (for upload tests), built without extra dependencies. */
export function solidPng(width: number, height: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = (crcTable[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x5a)]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Waits for an interactive island to hydrate (it carries data-ready="true") before clicking, so a
 * click is never lost to a pre-hydration race. Does not cure docs/api-gaps.md#flaky-click on its own.
 */
export async function clickReady(locator: Locator) {
  await expect(locator).toHaveAttribute("data-ready", "true");
  await locator.click();
}

/**
 * Clicks a client-side link and waits for the URL, clicking again if the first click is lost.
 * In the production build a Next.js link click right after load is sometimes dropped by the client
 * router (the RSC request returns 200 but the navigation never commits; docs/api-gaps.md#flaky-click).
 * Retrying makes the specs wait for the behaviour they assert, not for that race.
 */
export async function clickUntilUrl(page: Page, link: Locator, url: RegExp) {
  await expect(async () => {
    if (!url.test(page.url())) {
      await expect(link).toHaveAttribute("data-ready", "true", { timeout: 3_000 });
      await link.click({ timeout: 3_000 });
    }
    await expect(page).toHaveURL(url, { timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
}

/**
 * Asserts something that appears after a `router.refresh()`. The same dropped-navigation race can
 * swallow the refresh (docs/api-gaps.md#flaky-click); the data is already saved, so reload and
 * check again instead of failing on the race.
 */
export async function expectAfterRefresh(page: Page, assertion: () => Promise<void>) {
  await expect(async () => {
    try {
      await assertion();
    } catch (err) {
      await page.reload();
      throw err;
    }
  }).toPass({ timeout: 20_000 });
}

/**
 * Picks a pickup and return day in the shared date-range picker (the page's only one, or the
 * one inside `scope`): opens it, pages forward to each day, clicks it, then presses Done.
 */
export async function pickRange(page: Page, start: string, end: string, scope: Page | Locator = page) {
  await scope.getByTestId("date-range-value").click();
  const panel = page.getByTestId("date-range-panel");
  for (const day of [start, end]) {
    const cell = panel.locator(`[data-date="${day}"]`);
    for (let i = 0; i < 80 && (await cell.count()) === 0; i++) {
      await panel.getByRole("button", { name: "Next month" }).click();
    }
    await cell.click();
  }
  await panel.getByRole("button", { name: "Done" }).click();
  await expect(panel).toBeHidden();
}
