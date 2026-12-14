import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import {
  MOCK,
  gotoHydrated,
  lastEmail,
  mockState,
  resetMock,
  seedUser,
  setScenario,
  signInWithEmailCode,
} from "./helpers";

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test.describe("sign-in page", () => {
  test("shows Google and email; Facebook and Apple stay hidden while disabled", async ({ page }) => {
    await gotoHydrated(page, "/sign-in");
    await expect(page.getByRole("heading", { level: 1, name: "Sign in to YBuy" })).toBeVisible();
    await expect(page.getByText("Continue with Google or email.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Facebook/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Apple/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Terms of Service" })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    await expectNoA11yViolations(page);
  });

  test("Terms open in a popup that can be closed or opened in a new tab", async ({ page }) => {
    await gotoHydrated(page, "/sign-in");
    await page.getByRole("link", { name: "Terms of Service" }).click();
    const dialog = page.getByRole("dialog", { name: "Terms of service" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("link", { name: /Open in new tab/ })).toHaveAttribute("target", "_blank");
    await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
    await expect(dialog).toBeHidden();
  });

  test("validates the email field", async ({ page }) => {
    await gotoHydrated(page, "/sign-in");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Enter your email address.")).toBeVisible();
    await page.getByLabel("Email").fill("claire@");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Enter an email address like name@example.com.")).toBeVisible();
  });

  test("shows a rate-limit message when too many emails are requested", async ({ page }) => {
    await gotoHydrated(page, "/sign-in");
    await page.getByLabel("Email").fill("ratelimit@example.com");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Too many attempts")).toBeVisible();
  });
});

test.describe("redirects and route protection", () => {
  test("sends signed-out visitors to sign-in with a return URL", async ({ page }) => {
    await page.goto("/owner?tab=listings");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fowner%3Ftab%3Dlistings$/);
  });

  test("keeps public pages public", async ({ page }) => {
    const res = await page.goto("/");
    expect(res?.status()).toBe(200);
    await expect(page).toHaveURL(/\/$/);
  });

  test("ignores off-site return URLs", async ({ page, request }) => {
    await seedUser(request, { email: "safe@example.com", onboarded: true });
    await signInWithEmailCode(page, request, "safe@example.com", "https://evil.example/steal");
    await expect(page).toHaveURL(new URL("/activity", test.info().project.use.baseURL).href);
  });

  test("bounces signed-in users away from /sign-in", async ({ page, request }) => {
    await seedUser(request, { email: "back@example.com", onboarded: true });
    await signInWithEmailCode(page, request, "back@example.com", "/activity");
    await expect(page).toHaveURL(/\/activity$/);
    await page.goto("/sign-in?next=/owner");
    await expect(page).toHaveURL(/\/owner$/);
  });
});

test.describe("OAuth (mocked provider round-trip)", () => {
  test("new Google user goes to onboarding, then the original destination", async ({
    page,
    request,
  }) => {
    await setScenario(request, {
      outcome: "success",
      email: "newbie@gmail.com",
      name: "Nora Newbie",
    });
    await gotoHydrated(page, "/sign-in?next=%2Factivity");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page).toHaveURL(/\/onboarding\?next=%2Factivity$/);
    await expect(page.getByRole("heading", { name: "Complete your profile" })).toBeVisible();
    await expect(page.getByLabel("First name")).toHaveValue("Nora");
  });

  test("returning, onboarded user lands on the return URL", async ({ page, request }) => {
    await seedUser(request, { email: "regular@gmail.com", name: "Rae Gular", onboarded: true });
    await setScenario(request, { outcome: "success", email: "regular@gmail.com" });
    await gotoHydrated(page, "/sign-in?next=%2Fowner");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page).toHaveURL(/\/owner$/);
    await expect(page.getByRole("button", { name: /Account menu, Rae Gular/ })).toBeVisible();
  });

  test("same verified email via Google signs into the existing account", async ({
    page,
    request,
  }) => {
    await seedUser(request, { email: "linked@example.com", name: "Lin Ked", onboarded: true });
    await setScenario(request, { outcome: "success", email: "linked@example.com" });
    await gotoHydrated(page, "/sign-in?next=%2Factivity");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page).toHaveURL(/\/activity$/);
    const state = await mockState(request);
    expect(state.users.filter((u) => u.email === "linked@example.com")).toHaveLength(1);
  });

  test("cancelled consent returns to sign-in with a friendly message", async ({
    page,
    request,
  }) => {
    await setScenario(request, { outcome: "cancel" });
    await gotoHydrated(page, "/sign-in?next=%2Factivity");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page).toHaveURL(/\/sign-in\?next=%2Factivity&error=oauth_cancelled$/);
    await expect(page.getByText("Sign-in was cancelled")).toBeVisible();
    await expectNoA11yViolations(page);
  });

  test("provider that shares no email is explained", async ({ page, request }) => {
    await setScenario(request, { outcome: "no_email" });
    await gotoHydrated(page, "/sign-in");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page.getByText("Your account didn't share an email address")).toBeVisible();
  });

  test("an unverified duplicate email is removed, not linked or duplicated", async ({
    page,
    request,
  }) => {
    await seedUser(request, { email: "taken@example.com", onboarded: true });
    await setScenario(request, { outcome: "duplicate", email: "taken@example.com" });
    await gotoHydrated(page, "/sign-in");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await expect(page).toHaveURL(/error=account_exists/);
    await expect(page.getByText("This email already has a YBuy account")).toBeVisible();
    const state = await mockState(request);
    expect(state.users.filter((u) => u.email === "taken@example.com")).toHaveLength(1);
    expect(state.deleted).toHaveLength(1);
    await expect(page.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible();
  });
});

test.describe("email sign-in", () => {
  test("the auth service refuses email requests without a CAPTCHA token", async ({ request }) => {
    const response = await request.post(`${MOCK}/auth/v1/otp`, {
      data: { email: "missing@example.com", create_user: true },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).code).toBe("captcha_failed");
  });

  test("blocks disposable signups but leaves existing accounts usable", async ({ page, request }) => {
    await gotoHydrated(page, "/sign-in");
    await page.getByLabel("Email").fill("new@mailinator.com");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Please use a permanent email address.")).toBeVisible();
    expect((await request.get(`${MOCK}/__mock/last-email?to=new%40mailinator.com`)).status()).toBe(404);

    await seedUser(request, { email: "existing@mailinator.com", onboarded: true });
    await signInWithEmailCode(page, request, "existing@mailinator.com");
    await expect(page).not.toHaveURL(/\/sign-in/);
  });

  for (const domain of ["outlook.com", "icloud.com", "company.example"]) {
    test(`allows a new ${domain} address`, async ({ page, request }) => {
      await gotoHydrated(page, "/sign-in");
      await page.getByLabel("Email").fill(`new@${domain}`);
      await page.getByRole("button", { name: "Email me a sign-in link" }).click();
      await expect(page.getByText("Check your inbox")).toBeVisible();
      expect((await lastEmail(request, `new@${domain}`)).token).toBeTruthy();
    });
  }

  test("code flow: wrong code is rejected, right code signs in", async ({ page, request }) => {
    await gotoHydrated(page, "/sign-in");
    await page.getByLabel("Email").fill("coder@example.com");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Check your inbox")).toBeVisible();
    await expect(page.getByRole("button", { name: /Resend email in \d+s/ })).toBeDisabled();

    await page.getByLabel("6-digit code").fill("12");
    await page.getByRole("button", { name: "Verify code" }).click();
    await expect(page.getByText("Enter the 6-digit code from your email.")).toBeVisible();

    await page.getByLabel("6-digit code").fill("000000");
    await page.getByRole("button", { name: "Verify code" }).click();
    await expect(page.getByText("That code didn't work.")).toBeVisible();

    const mail = await lastEmail(request, "coder@example.com");
    await page.getByLabel("6-digit code").fill(mail.token);
    await page.getByRole("button", { name: "Verify code" }).click();
    await expect(page).toHaveURL(/\/onboarding\?next=%2Factivity$/);
  });

  // Supabase reports reused and expired links with the same code (otp_expired), so both show the
  // "expired" message, which says links work once.
  test("magic link signs in once; reuse and expiry are explained", async ({ page, request }) => {
    await gotoHydrated(page, "/sign-in?next=%2Factivity");
    await page.getByLabel("Email").fill("linky@example.com");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Check your inbox")).toBeVisible();
    const mail = await lastEmail(request, "linky@example.com");
    const link = `/auth/confirm?token_hash=${mail.token_hash}&type=email&next=%2Factivity`;

    await page.goto(link);
    await expect(page).toHaveURL(/\/onboarding\?next=%2Factivity$/);

    await page.context().clearCookies();
    await page.goto(link);
    await expect(page).toHaveURL(/error=link_expired/);
    await expect(page.getByText("That sign-in link has expired")).toBeVisible();

    await page.getByLabel("Email").fill("late@example.com");
    await page.getByRole("button", { name: "Email me a sign-in link" }).click();
    await expect(page.getByText("Check your inbox")).toBeVisible();
    const late = await lastEmail(request, "late@example.com");
    await request.post(`${MOCK}/__mock/expire-emails`);
    await page.goto(`/auth/confirm?token_hash=${late.token_hash}&type=email`);
    await expect(page.getByText("That sign-in link has expired")).toBeVisible();
  });

  test("a callback without a code is handled", async ({ page }) => {
    await page.goto("/auth/callback");
    await expect(page).toHaveURL(/error=oauth_failed/);
    await expect(page.getByText("We couldn't sign you in")).toBeVisible();
  });
});
