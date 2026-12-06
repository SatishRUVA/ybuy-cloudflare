import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import {
  gotoHydrated,
  lastEmail,
  mockState,
  resetMock,
  setScenario,
  signInWithEmailCode,
  solidPng,
} from "./helpers";

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

async function fillProfile(page: Page) {
  await page.getByLabel("First name").fill("Claire");
  await page.getByLabel("Last name").fill("Bennett");
  await page.getByLabel("City").fill("Omaha");
  await page.getByLabel("ZIP code").fill("68132");
}

test("picking a city suggestion fills the city and ZIP", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "city@example.com");
  await expect(page).toHaveURL(/\/onboarding/);
  await page.getByLabel("City").fill("Omaha");
  await page.getByRole("option", { name: /Omaha/ }).click();
  await expect(page.getByLabel("City")).toHaveValue("Omaha");
  await expect(page.getByLabel("ZIP code")).toHaveValue("68132");
});

function saveButton(page: Page) {
  // Desktop renders it in the side panel, mobile in the sticky bar; exactly one is visible.
  return page.getByRole("button", { name: "Save & enter YBuy" }).locator("visible=true");
}

test("onboarding page is accessible and shows the checks", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "a11y@example.com");
  await expect(page).toHaveURL(/\/onboarding/);
  await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Profile completeness" })).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
  await expectNoA11yViolations(page);
});

test("validates each field and summarises errors", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "validate@example.com");
  await expect(page).toHaveURL(/\/onboarding/);
  await page.getByLabel("ZIP code").fill("68");
  await saveButton(page).click();
  await expect(page.getByText("Some details need attention")).toBeVisible();
  await expect(page.getByText("Enter your first name.")).toBeVisible();
  await expect(page.getByText("Enter a 5-digit ZIP code, like 68132.")).toBeVisible();
  await expect(
    page.getByText("Agree to the Terms of Service and Privacy Policy to continue."),
  ).toBeVisible();
  await expect(page.getByLabel("First name")).toHaveAttribute("aria-invalid", "true");
});

test("uploads a compressed profile photo and rejects bad files", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "photo@example.com");
  await expect(page).toHaveURL(/\/onboarding/);
  const input = page.locator('input[type="file"]');

  await input.setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hi"),
  });
  await expect(page.getByText("Use a JPG, PNG or WebP photo.")).toBeVisible();

  await input.setInputFiles({
    name: "tiny.png",
    mimeType: "image/png",
    buffer: solidPng(200, 200),
  });
  await expect(page.getByText("Choose a photo at least 320 × 320 pixels.")).toBeVisible();

  await input.setInputFiles({ name: "me.png", mimeType: "image/png", buffer: solidPng(1200, 800) });
  await expect(page.getByText("Photo saved.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Change photo" })).toBeVisible();

  const state = await mockState(request);
  const [object] = state.objects;
  expect(object).toMatch(/^avatars\/[0-9a-f-]+\/avatar-\d+\.(webp|jpg)$/);
  expect(state.profiles[0]?.avatar_path).toBe(object?.replace("avatars/", ""));
});

test("completes onboarding, returns to the destination and wires the mode switch", async ({
  page,
  request,
}) => {
  await page.goto("/owner");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fowner/);
  await signInWithEmailCode(page, request, "finisher@example.com", "/owner");
  await expect(page).toHaveURL(/\/onboarding\?next=%2Fowner$/);

  // Not onboarded yet: protected pages send you back here.
  await page.goto("/activity");
  await expect(page).toHaveURL(/\/onboarding\?next=%2Factivity$/);

  await fillProfile(page);
  await page.getByRole("combobox", { name: "I plan to use YBuy for" }).click();
  await page.getByRole("option", { name: "Both renting and listing" }).click();
  await page.getByRole("checkbox", { name: /I agree to YBuy's/ }).check();
  await saveButton(page).click();
  await expect(page.getByRole("heading", { name: "Add your phone" })).toBeVisible();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await expect(page.getByText("You'll miss 500 points ($5), and support is limited to messages (no call-backs).")).toBeVisible();
  await page.getByRole("button", { name: "Skip anyway" }).click();
  await expect(page).toHaveURL(/\/activity$/);

  // Renting → Owning persists on the profile and moves to the owner dashboard.
  await gotoHydrated(page, "/activity");
  const modes = page.getByRole("navigation", { name: "Account mode" });
  await expect(modes.getByRole("link", { name: "Renting" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await modes.getByRole("link", { name: "Owning" }).click();
  await expect(page).toHaveURL(/\/owner$/);
  await expect(modes.getByRole("link", { name: "Owning" })).toHaveAttribute("aria-current", "page");
  const state = await mockState(request);
  expect(state.profiles[0]?.active_mode).toBe("owning");
  expect(state.profiles[0]?.owner_enabled_at).not.toBeNull();
  await expectNoA11yViolations(page);

  // Mode survives a reload (real state, not the URL).
  await page.reload();
  await expect(
    page.getByRole("navigation", { name: "Account mode" }).getByRole("link", { name: "Owning" }),
  ).toHaveAttribute("aria-current", "page");
  // Finished users don't see onboarding again.
  await page.goto("/onboarding");
  await expect(page).toHaveURL(new URL("/", test.info().project.use.baseURL).href);
});

for (const reducedMotion of ["no-preference", "reduce"] as const) {
test(`verifies the onboarding phone using a phone-change SMS code (${reducedMotion})`, async ({ page, request }) => {
  await page.emulateMedia({ reducedMotion });
  await signInWithEmailCode(page, request, `phone-${reducedMotion}@example.com`);
  await fillProfile(page);
  await page.getByRole("checkbox", { name: /I agree to YBuy's/ }).check();
  await saveButton(page).click();
  await page.getByLabel("Phone number").fill("(402) 555-4821");
  await page.getByRole("button", { name: "Send code" }).click();
  await expect(page.getByRole("button", { name: "Resend in 60s" })).toBeDisabled();
  await page.getByLabel("6-digit SMS code").fill("654321");
  await page.getByRole("button", { name: "Verify phone" }).click();
  const celebration = page.locator("[data-reward-celebration]");
  await expect(celebration).toBeVisible();
  await expect(celebration.getByRole("status")).toHaveText("500 points added. 5 dollars rental credit.");
  await expect(celebration.getByRole("button", { name: "Continue" })).toBeFocused();
  await expect(celebration.locator(".tabular-nums")).toHaveText("+500");
  await expect(page.locator("[data-site-header]")).toContainText("500");
  if (reducedMotion === "reduce") {
    await expect(page.locator("[data-reward-confetti]")).toHaveCount(0);
    expect(await celebration.evaluate((element) => getComputedStyle(element).animationDuration)).toBe("0.16s");
  } else {
    expect(await celebration.locator(".reward-coin").evaluate((element) => getComputedStyle(element).animationDuration)).toBe("0.3s");
    await expect(page.locator("[data-reward-confetti]")).toHaveCount(0, { timeout: 1500 });
  }
  await celebration.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(new URL("/", test.info().project.use.baseURL).href);
});
}

test("unverified provider email must be confirmed by email link before finishing", async ({
  page,
  request,
}) => {
  await setScenario(request, {
    outcome: "unverified",
    email: "fb-user@example.com",
    name: "Fay Book",
  });
  await gotoHydrated(page, "/sign-in");
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await expect(page).toHaveURL(/\/onboarding$/);
  await expect(page.getByRole("heading", { name: "Email verification" })).toBeVisible();

  await fillProfile(page);
  await page.getByRole("checkbox", { name: /I agree to YBuy's/ }).check();
  await saveButton(page).click();
  await expect(page.getByText("Confirm your email to finish")).toBeVisible();

  await page.getByRole("textbox", { name: "Email", exact: true }).fill("fay@example.com");
  await page.getByRole("button", { name: "Send verification link" }).click();
  await expect(page.getByText("Check your inbox")).toBeVisible();
  const mail = await lastEmail(request, "fay@example.com");
  expect(mail.type).toBe("email_change");
  await page.goto(
    `/auth/confirm?token_hash=${mail.token_hash}&type=email_change&next=%2Fonboarding`,
  );
  await expect(page).toHaveURL(/\/onboarding\?email_verified=1$/);
  await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();
});
