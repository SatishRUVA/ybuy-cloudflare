import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { gotoHydrated, pickRange, resetMock } from "./helpers";

const section = (page: Page, name: string) => page.getByRole("region", { name });

/** Which section a request belongs to, from its URL filters. */
const kind = (url: string) =>
  url.includes("bidding=1") ? "bidding" : url.includes("sort=distance") ? "near" : "popular";

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("hero search opens /search with the URL filters", async ({ page }) => {
  await gotoHydrated(page, "/");
  await expect(page.getByText("Nearby · 5 mi")).toBeVisible();
  await page.getByLabel("What do you need?").fill("ladder");
  await page.getByLabel("Distance").click();
  await page.getByRole("option", { name: "Within 10 miles" }).click();
  await pickRange(page, "2030-03-10", "2030-03-11");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?/);
  const url = new URL(page.url());
  expect(Object.fromEntries(url.searchParams)).toEqual({
    q: "ladder",
    lat: "41.257",
    lng: "-95.934",
    from: "2030-03-10",
    to: "2030-03-11",
    dist: "10",
  });
});

test("hero search offers distance instead of a ZIP field", async ({ page }) => {
  await gotoHydrated(page, "/");
  const form = page.getByRole("search", { name: "Find a rental" });
  await expect(form.getByLabel("Distance")).toBeVisible();
  await expect(form.getByLabel("City or ZIP code")).toHaveCount(0);
  await form.getByLabel("Distance").click();
  await expect(page.getByRole("option", { name: "Any distance" })).toBeVisible();
});

test("hero badge follows the chosen distance, including after a search", async ({ page }) => {
  await gotoHydrated(page, "/");
  await expect(page.getByText("Nearby · 5 mi")).toBeVisible();
  await page.getByLabel("Distance").click();
  await page.getByRole("option", { name: "Within 25 miles" }).click();
  await expect(page.getByText("Nearby · 25 mi")).toBeVisible();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page).toHaveURL(/dist=25/);
  await page.goto("/");
  await expect(page.getByText("Nearby · 25 mi")).toBeVisible();
});

test("category chips come from the categories and open a filtered search", async ({ page }) => {
  await gotoHydrated(page, "/");
  const chips = page.getByTestId("category-chips").getByRole("link");
  await expect(chips.first()).toBeVisible();
  expect(await chips.count()).toBeGreaterThan(2);
  await page.getByTestId("category-chips").getByRole("link", { name: "Outdoors" }).click();
  await expect(page).toHaveURL(/\/search\?cat=outdoors/);
});

test("category tiles stay compact at desktop width", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1280");
  await gotoHydrated(page, "/");
  const tile = page.getByTestId("category-chips").getByRole("link").first();
  await expect(tile).toBeVisible();
  const bounds = await tile.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.width).toBeLessThanOrEqual(150);
  expect(bounds!.height).toBeLessThanOrEqual(110);
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
});

test("category tiles display loaded photos", async ({ page }) => {
  await gotoHydrated(page, "/");
  const chips = page.getByTestId("category-chips");
  const links = chips.getByRole("link");
  await links.first().scrollIntoViewIfNeeded();
  const photos = chips.locator("img");
  await expect(photos).toHaveCount(await links.count());
  await expect
    .poll(() =>
      photos.evaluateAll((images) =>
        images.every(
          (image) =>
            image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0,
        ),
      ),
    )
    .toBe(true);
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

test("location is requested on load and re-centres the sections", async ({ page, context }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 40.8136, longitude: -96.7026 });
  await gotoHydrated(page, "/");
  await expect(page.getByText("Nearby · 5 mi")).toBeVisible();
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

test("signed-out home puts listings first on phones and explains renting", async ({ page }) => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoHydrated(page, "/");
    const near = section(page, "Near you");
    await expect(near.getByRole("article").first()).toBeVisible();
    const hero = section(page, "Someone on your street already owns it.");
    const nearBox = await near.boundingBox();
    const heroBox = await hero.boundingBox();
    expect(nearBox).not.toBeNull();
    expect(heroBox).not.toBeNull();
    expect(width === 375 ? nearBox!.y < heroBox!.y : heroBox!.y < nearBox!.y).toBe(true);
    for (const text of [
      "Email verification",
      "Card payments at checkout",
      "Optional damage protection",
      "Find it nearby",
      "Book and pay on YBuy",
      "Pick up with a PIN",
    ]) await expect(page.getByText(text, { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
});

test("signed-out home reading order matches its responsive layout", async ({ page }) => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoHydrated(page, "/");
    const near = section(page, "Near you");
    await expect(near.getByRole("article").first()).toBeVisible();
    await expect(page.getByText("Email verification", { exact: true })).toBeVisible();
    const listingFirst = await near.evaluate((node) => {
      const hero = document.getElementById("home-hero-heading");
      if (!hero) throw new Error("Home hero not found");
      return Boolean(node.compareDocumentPosition(hero) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(listingFirst).toBe(width === 375);
  }
});
