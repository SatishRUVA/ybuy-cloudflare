import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { gotoHydrated, resetMock, seedUser, signInWithEmailCode } from "./helpers";

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test.describe("layout shell", () => {
  test("renders landmarks and a signed-out header", async ({ page }, info) => {
    await gotoHydrated(page, "/");
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByRole("contentinfo")).toBeVisible();
    await expect(page.getByRole("link", { name: "YBuy home" }).first()).toBeVisible();
    await expect(page.getByRole("banner").getByRole("link", { name: "Sign in" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Notifications/ })).toHaveCount(0);

    const desktop = info.project.name === "desktop-1280";
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible({
      visible: desktop,
    });
    await expect(page.getByRole("navigation", { name: "Mobile" })).toHaveCount(0);
    if (desktop) {
      await expect(page.getByRole("navigation", { name: "Primary" }).getByRole("link")).toHaveCount(4);
      await expect(page.getByRole("banner").getByRole("link", { name: "Help" })).toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Explore" }),
      ).toHaveAttribute("aria-current", "page");
    }
  });

  test("shows real activity and unread counts on desktop and phone", async ({ page, request }) => {
    await signInWithEmailCode(page, request, "badges@example.com");
    await page.route("**/api/me/badges", (route) => route.fulfill({ json: { renting: 2, owning: 3 } }));
    await page.route("**/api/me/summary", (route) =>
      route.fulfill({ json: { unread: { messages: 4, notifications: 6 }, unpaidBalanceCents: 0 } }),
    );
    await gotoHydrated(page, "/");
    const primary = page.getByRole("navigation", { name: "Primary" });
    await expect(primary.getByRole("link", { name: /Activity\s*, 5 activity items/ })).toBeVisible();
    await expect(primary.getByRole("link", { name: /Messages\s*, 4 unread/ })).toBeVisible();
    await expect(page.getByRole("link", { name: "Notifications, 6 unread" })).toBeVisible();
    await expect(page.getByTestId("location-chip")).toBeVisible();
    await expect(page.getByRole("banner").getByText(/points/i)).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.getByTestId("location-chip")).toBeHidden();
    const mobile = page.getByRole("navigation", { name: "Mobile" });
    await expect(mobile.getByRole("link")).toHaveCount(5);
    await expect(mobile.getByRole("link", { name: /Activity\s*, 5 activity items/ })).toBeVisible();
    await expect(mobile.getByRole("link", { name: /Messages\s*, 4 unread/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  });

  test("phone navigation contrast and signed-out visibility", async ({ page, request }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await gotoHydrated(page, "/");
    await expect(page.getByRole("navigation", { name: "Mobile" })).toHaveCount(0);
    await seedUser(request, { email: "contrast@example.com", onboarded: true });
    await signInWithEmailCode(page, request, "contrast@example.com");
    await gotoHydrated(page, "/");
    const mobile = page.getByRole("navigation", { name: "Mobile" });
    const colors = await mobile.getByRole("link", { name: /Explore/ }).evaluate((el) => {
      const foreground = getComputedStyle(el).color;
      const pill = el.querySelector("[aria-hidden='true']");
      return { foreground, background: pill ? getComputedStyle(pill).backgroundColor : "" };
    });
    const luminance = (color: string) => {
      const channels = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(color);
      if (!channels) throw new Error(`Unexpected color: ${color}`);
      const linear = (channel: string | undefined) => {
        const c = Number(channel) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * linear(channels[1]) + 0.7152 * linear(channels[2]) + 0.0722 * linear(channels[3]);
    };
    expect(colors.background).not.toBe("");
    expect((luminance(colors.background) + 0.05) / (luminance(colors.foreground) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  test("activity overview and prototype parity captures", async ({ page, request }) => {
    await seedUser(request, { email: "parity@example.com", onboarded: true });
    await signInWithEmailCode(page, request, "parity@example.com");
    await expect(page).toHaveURL(/\/activity$/);
    for (const width of [375, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await gotoHydrated(page, "/activity");
      await expect(page.getByRole("heading", { name: "Activity", exact: true })).toBeVisible();
      await expect(page.getByRole("navigation", { name: "Activity sections" }).getByRole("link")).toHaveCount(4);
      await page.screenshot({ path: `.logs/parity/v3/app-${width}.png`, fullPage: true });
      await page.goto("/ybuy-customer-prototype.html#activity");
      await page.evaluate(() => {
        const state = JSON.parse(localStorage.getItem("ybuy-customer-app-v1") ?? "{}");
        state.session = true;
        localStorage.setItem("ybuy-customer-app-v1", JSON.stringify(state));
      });
      await page.reload();
      await page.screenshot({ path: `.logs/parity/v3/prototype-${width}.png`, fullPage: true });
    }
    await page.goto("/activity?tab=saved&page=2");
    await expect(page).toHaveURL(/\/activity\/bookings\?tab=saved&page=2$/);
  });

  test("has no horizontal overflow", async ({ page }) => {
    await page.goto("/");
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
  });

  test("skip link is the first tab stop and moves focus to main", async ({ page }) => {
    await page.goto("/");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to main content" });
    await expect(skip).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main")).toBeFocused();
  });

  test("account menu opens from the keyboard and closes with Escape", async ({ page, request }) => {
    await signInWithEmailCode(page, request, "menu@example.com");
    await page.waitForURL(/\/onboarding/);
    await gotoHydrated(page, "/");
    const trigger = page.getByRole("button", { name: /Account menu/ });
    await trigger.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /Owning/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("unknown routes show the not-found page", async ({ page }) => {
    const res = await page.goto("/definitely-not-a-page");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "We couldn't find that page" })).toBeVisible();
  });

  test("home page has no axe violations", async ({ page }) => {
    await gotoHydrated(page, "/");
    await expectNoA11yViolations(page);
  });
});

test.describe("component gallery", () => {
  test("has no axe violations", async ({ page }) => {
    await gotoHydrated(page, "/dev/ui");
    await expect(page.getByRole("heading", { name: "Component gallery" })).toBeVisible();
    await expectNoA11yViolations(page);
  });

  test("switch toggles with the keyboard", async ({ page }) => {
    await gotoHydrated(page, "/dev/ui");
    const toggle = page.getByRole("switch", { name: "Outbid alerts" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  test("radio cards move with arrow keys and skip unavailable options", async ({ page }) => {
    await gotoHydrated(page, "/dev/ui");
    const group = page.getByRole("radiogroup", { name: "Delivery type" });
    await group.getByRole("radio", { name: /Both ways/ }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(group.getByRole("radio", { name: /Drop-off only/ })).toBeChecked();
    await page.keyboard.press("ArrowRight");
    await expect(group.getByRole("radio", { name: /Both ways/ })).toBeChecked();
    await expect(group.getByRole("radio", { name: /Return pickup only/ })).toBeDisabled();
  });

  test("dialog traps focus, closes on Escape and restores focus", async ({ page }) => {
    await gotoHydrated(page, "/dev/ui");
    const trigger = page.getByRole("button", { name: "Open filters" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Filters" });
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("broken photos fall back to a labelled placeholder", async ({ page }) => {
    await gotoHydrated(page, "/dev/ui");
    const section = page.getByRole("region", { name: "Images with fallback" });
    await section.scrollIntoViewIfNeeded();
    await expect(section.getByRole("img", { name: "Photo unavailable" })).toBeVisible();
    await expect(section.getByRole("img", { name: "No photo yet" })).toBeVisible();
    await expect(section.getByRole("img", { name: "Round wooden coffee table" })).toBeVisible();
  });
});
