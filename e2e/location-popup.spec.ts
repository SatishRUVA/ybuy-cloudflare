import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { gotoHydrated, resetMock } from "./helpers";

// Location permission denied; the IP fallback is DEV_GEO_ZIP=68102 / DEV_GEO_CITY=Omaha (playwright.config.ts).
test.use({ permissions: [] });

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

const popup = (page: Page) => page.getByRole("dialog", { name: "Where should we look?" });
/** The results behind the popup (the rest of the page is aria-hidden while it is open). */
const nearResults = (page: Page) =>
  page
    .locator("section")
    .filter({
      has: page.getByRole("heading", { includeHidden: true, name: /Near you|Rentals near/ }),
    })
    .locator("article");

test("shows once with the fallback place, results already behind it", async ({ page, context }) => {
  const zips: string[] = [];
  page.on("request", (r) => {
    const m = /[?&]zip=(\d{5})/.exec(r.url());
    if (r.url().includes("/api/search?") && m?.[1]) zips.push(m[1]);
  });
  await gotoHydrated(page, "/");
  const dialog = popup(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleDescription(
    "Location is off, so we're showing rentals near Omaha. Is that right?",
  );
  await expect(nearResults(page).first()).toBeAttached();
  expect(zips).toContain("68102");
  await expect(dialog.getByRole("combobox", { name: "City or ZIP code" })).toBeFocused();
  await expect(dialog.getByRole("button", { name: "Use my location" })).toHaveCount(0);
  await expect(dialog.getByText("How to turn location back on")).toBeVisible();
  const cookies = await context.cookies();
  expect(cookies.find((c) => c.name === "ybuy_loc_prompted")?.value).toBe("1");
  await expectNoA11yViolations(page);

  await page.reload();
  await expect(nearResults(page).first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(popup(page)).toBeHidden();
});

test('"Yes, looks right" closes and keeps the fallback place', async ({ page, context }) => {
  await gotoHydrated(page, "/");
  await popup(page).getByRole("button", { name: "Yes, looks right" }).click();
  await expect(popup(page)).toBeHidden();
  await expect(page.getByTestId("location-chip")).toHaveText(/Omaha/);
  await expect(page.getByTestId("location-chip")).toBeFocused();
  await expect(page).toHaveTitle(/Rentals near Omaha/);
  await expect(page.getByTestId("location-announcer")).toHaveText("Showing rentals near Omaha");
  expect((await context.cookies()).some((c) => c.name === "ybuy_loc")).toBe(true);
  // "Yes" doesn't add a recent place.
  await page.getByTestId("location-chip").click();
  await expect(page.getByText("Recent:")).toHaveCount(0);
});

test("typing a ZIP updates the results and Recent places", async ({ page }) => {
  await gotoHydrated(page, "/");
  const field = popup(page).getByRole("combobox", { name: "City or ZIP code" });
  const reloaded = page.waitForRequest(
    (r) => r.url().includes("/api/search?") && r.url().includes("zip=68512"),
  );
  await field.fill("68512");
  await field.press("Enter");
  await reloaded;
  await expect(popup(page)).toBeHidden();
  await expect(page.getByTestId("location-chip")).toHaveText(/Lincoln/);
  await expect(page.getByTestId("location-chip")).not.toHaveText(/68512/);
  await expect(page.getByRole("heading", { name: "Rentals near Lincoln" })).toBeVisible();

  // An unknown ZIP is rejected inline.
  await page.getByTestId("location-chip").click();
  const card = page.getByRole("dialog", { name: "Change location" });
  const cardField = card.getByRole("combobox", { name: "City or ZIP code" });
  await cardField.fill("99999");
  await cardField.press("Enter");
  await expect(card.getByRole("alert")).toHaveText("We don't have that ZIP yet. Try a nearby one.");

  // Another place: the previous one becomes a Recent chip (the current place is never a chip).
  await cardField.fill("68132");
  await cardField.press("Enter");
  await expect(page.getByTestId("location-chip")).toHaveText(/Omaha/);
  await page.getByTestId("location-chip").click();
  const recent = page.getByRole("list", { name: "Recent:" });
  await expect(recent.getByRole("button")).toHaveText(["Lincoln"]);

  // Same list on the search page.
  await page.keyboard.press("Escape");
  await gotoHydrated(page, "/search");
  await page.getByRole("heading", { name: "Rent from your neighbors" }).locator("..").getByRole("button", { name: "Omaha" }).click();
  await expect(page.getByRole("dialog", { name: "Change location" }).getByRole("list", { name: "Recent:" }).getByRole("button")).toHaveText([
    "Lincoln",
  ]);
});

test("Esc closes the popup and returns focus to the location chip", async ({ page }) => {
  await gotoHydrated(page, "/");
  await expect(popup(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popup(page)).toBeHidden();
  await expect(page.getByTestId("location-chip")).toBeFocused();
  await expect(page.getByTestId("location-chip")).toHaveText(/Omaha/);
});

test("phone width shows a bottom sheet with a grab handle", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoHydrated(page, "/");
  const dialog = popup(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("location-popup-handle")).toBeVisible();
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box ? Math.round(box.y + box.height) : 0;
    })
    .toBe(844);
  const box = await dialog.boundingBox();
  expect(box?.width).toBe(390);
});
