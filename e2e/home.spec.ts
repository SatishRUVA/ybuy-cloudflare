import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { gotoHydrated, resetMock } from "./helpers";

const section = (page: Page, name: string) => page.getByRole("region", { name });

/** Which section a request belongs to, from its URL filters. */
const kind = (url: string) =>
  url.includes("bidding=1") ? "bidding" : url.includes("sort=distance") ? "near" : "popular";

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("hero search opens /search with the URL filters", async ({ page }) => {
  await gotoHydrated(page, "/");
  await page.getByLabel("What do you need?").fill("ladder");
  await page.getByLabel("ZIP code").fill("68512");
  await page.getByLabel("Pickup").fill("2030-03-10");
  await page.getByLabel("Return").fill("2030-03-11");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?/);
  const url = new URL(page.url());
  expect(Object.fromEntries(url.searchParams)).toEqual({
    q: "ladder",
    zip: "68512",
    from: "2030-03-10",
    to: "2030-03-11",
  });
});

test("hero search validates the ZIP and the dates", async ({ page }) => {
  await gotoHydrated(page, "/");
  await page.getByLabel("ZIP code").fill("00000");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("We don't have that ZIP code.")).toBeVisible();
  await page.getByLabel("ZIP code").fill("");
  await page.getByLabel("Pickup").fill("2030-03-10");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.getByText("Choose both a pickup and a return date.")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test("category chips come from the categories and open a filtered search", async ({ page }) => {
  await gotoHydrated(page, "/");
  const chips = page.getByTestId("category-chips").getByRole("link");
  await expect(chips.first()).toBeVisible();
  expect(await chips.count()).toBeGreaterThan(2);
  await page.getByTestId("category-chips").getByRole("link", { name: "Outdoors" }).click();
  await expect(page).toHaveURL(/\/search\?cat=outdoors/);
});

test("sections show real listings; Live bidding has only bidding listings", async ({ page }) => {
  await gotoHydrated(page, "/");
  for (const name of ["Near you", "Popular", "Live bidding"]) {
    await expect(section(page, name).getByRole("article").first()).toBeVisible();
    expect(await section(page, name).getByRole("article").count()).toBeLessThanOrEqual(4);
  }
  const bidding = section(page, "Live bidding").getByRole("article");
  for (let i = 0; i < (await bidding.count()); i++) {
    await expect(bidding.nth(i).getByText("Bidding", { exact: true })).toBeVisible();
  }
  await section(page, "Live bidding").getByRole("link", { name: /See all/ }).click();
  await expect(page).toHaveURL(/bidding=1/);
});

test("each section has its own loading, empty and error state", async ({ page }) => {
  await page.route("**/api/search?**", async (route) => {
    const k = kind(route.request().url());
    if (k === "near") {
      await new Promise((r) => setTimeout(r, 1500));
      return route.continue();
    }
    if (k === "popular") {
      return route.fulfill({ json: { results: [], total: 0, page: 1 } });
    }
    return route.fulfill({ status: 500, json: { error: "boom" } });
  });
  await page.goto("/");
  await expect(page.getByTestId("home-near-skeleton")).toBeVisible();
  await expect(section(page, "Popular").getByText("No popular rentals yet")).toBeVisible();
  await expect(
    section(page, "Live bidding").getByRole("alert").filter({ hasText: "Couldn't load" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(section(page, "Near you").getByRole("article").first()).toBeVisible();
  await expectNoA11yViolations(page);
});

test("a failed section can be retried", async ({ page }) => {
  let fail = true;
  await page.route("**/api/search?**bidding=1**", (route) =>
    fail
      ? route.fulfill({ status: 500, json: { error: "boom" } })
      : route.continue(),
  );
  await page.goto("/");
  const alert = section(page, "Live bidding").getByRole("alert");
  await expect(alert).toBeVisible({ timeout: 15_000 });
  fail = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(section(page, "Live bidding").getByRole("article").first()).toBeVisible();
});

test("Use my location re-centres the sections", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 40.8136, longitude: -96.7026 });
  await gotoHydrated(page, "/");
  await page.getByRole("button", { name: "Use my location" }).click();
  await expect(page.getByText("Showing rentals near your location")).toBeVisible();
  await section(page, "Near you").getByRole("link", { name: /See all/ }).click();
  await expect(page).toHaveURL(/lat=40\.814/);
});

test("home page has no axe violations", async ({ page }) => {
  await gotoHydrated(page, "/");
  await expect(section(page, "Live bidding").getByRole("article").first()).toBeVisible();
  await expectNoA11yViolations(page);
});

test("home page does not overflow horizontally", async ({ page }) => {
  await gotoHydrated(page, "/");
  await expect(section(page, "Popular").getByRole("article").first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});
