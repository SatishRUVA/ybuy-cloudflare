import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickReady, gotoHydrated, lastEmail, pickRange, resetMock, seedUser } from "./helpers";

const cards = (page: Page) => page.getByRole("article");
const status = (page: Page) =>
  page.getByRole("status").filter({ hasText: /rentals? near|Searching/ });

/** Opens the filters where they live: the sidebar on desktop, the bottom sheet on mobile. */
async function withFilters(page: Page, fn: (scope: Locator) => Promise<void>) {
  const mobile = (page.viewportSize()?.width ?? 1280) < 1024;
  if (!mobile) return fn(page.getByRole("complementary", { name: "Filters" }));
  await page.getByRole("button", { name: /^Filters/ }).click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await fn(sheet);
  await sheet.getByRole("button", { name: "Show results" }).click();
  await expect(sheet).toBeHidden();
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("shows results with the card details and a total", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await expect(cards(page)).toHaveCount(6);
  await expect(status(page)).toHaveText("13 rentals near Omaha, NE");
  const first = cards(page).first();
  await expect(first.getByRole("link", { name: "Extension ladder" })).toBeVisible();
  await expect(first.getByText("$25/day")).toBeVisible();
  await expect(first.getByText(/\d\.\d mi/)).toBeVisible();
  await expect(first.getByText("No reviews yet")).toBeVisible();
  await expect(first.getByRole("button", { name: "Save Extension ladder" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("shows a loading skeleton while results load", async ({ page }) => {
  await page.route("**/api/search?**", async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.goto("/search");
  await expect(page.getByTestId("results-skeleton")).toBeVisible();
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByTestId("results-skeleton")).toHaveCount(0);
});

test("filters sync to the URL and survive a reload", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await withFilters(page, async (scope) => {
    await scope.getByRole("switch", { name: "Delivery available" }).click();
    await scope.getByRole("button", { name: "Outdoors", pressed: false }).click();
  });
  await expect(page).toHaveURL(/cat=outdoors/);
  await expect(page).toHaveURL(/delivery=1/);
  await expect(status(page)).toHaveText("2 rentals near Omaha, NE");

  await page.reload();
  await expect(status(page)).toHaveText("2 rentals near Omaha, NE");
  await withFilters(page, async (scope) => {
    await expect(scope.getByRole("switch", { name: "Delivery available" })).toBeChecked();
    await expect(scope.getByRole("button", { name: "Outdoors" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await scope.getByRole("button", { name: "Reset all" }).click();
  });
  await expect(page).not.toHaveURL(/cat=|delivery=/);
  await expect(status(page)).toHaveText("13 rentals near Omaha, NE");
});

test("shared URLs apply every filter", async ({ page }) => {
  await gotoHydrated(page, "/search?cat=party&bidding=1");
  await expect(status(page)).toHaveText("2 rentals near Omaha, NE");
  await expect(cards(page).getByRole("link", { name: "Bounce house" })).toBeVisible();

  await page.goto("/search?max=20&sort=price_asc");
  await expect(status(page)).toHaveText("4 rentals near Omaha, NE");
  await expect(cards(page).first().getByRole("link", { name: "Camp stove kit" })).toBeVisible();
});

test("distance and date filters narrow the results", async ({ page }) => {
  await gotoHydrated(page, "/search?sort=price_desc");
  await withFilters(page, async (scope) => {
    await scope.getByRole("combobox", { name: "Distance" }).click();
  await scope.getByRole("option", { name: "Within 5 miles" }).click();
  });
  await expect(page).toHaveURL(/dist=5/);
  await expect(status(page)).toHaveText("7 rentals near Omaha, NE");
  await expect(cards(page).getByRole("link", { name: "Pressure washer" })).toBeVisible();

  await withFilters(page, async (scope) => {
    await pickRange(page, "2027-03-11", "2027-03-12", scope);
  });
  await expect(page).toHaveURL(/from=2027-03-11&to=2027-03-12/);
  await expect(status(page)).toHaveText("6 rentals near Omaha, NE");
  await expect(cards(page).getByRole("link", { name: "Pressure washer" })).toHaveCount(0);
});

test("sorting and pagination update the URL", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await page.getByRole("combobox", { name: "Sort by" }).click();
  await page.getByRole("option", { name: "Price: high to low" }).click();
  await expect(page).toHaveURL(/sort=price_desc/);
  await expect(cards(page).first().getByRole("link", { name: "Bounce house" })).toBeVisible();

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByText("Page 2 of 3")).toBeVisible();
  await expect(cards(page)).toHaveCount(6);
});

test("text search", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await page.getByRole("searchbox", { name: "Search items" }).fill("kayak");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=kayak/);
  await expect(cards(page)).toHaveCount(1);
});

test("typing in the search box replaces history; applying filters pushes it", async ({ page }) => {
  await gotoHydrated(page, "/search");
  const before = await page.evaluate(() => history.length);
  await page.getByRole("searchbox", { name: "Search items" }).pressSequentially("kayak");
  await expect(page).toHaveURL(/q=kayak/);
  await expect(cards(page)).toHaveCount(1);
  expect(await page.evaluate(() => history.length)).toBe(before);

  await page.getByRole("combobox", { name: "Sort by" }).click();
  await page.getByRole("option", { name: "Price: low to high" }).click();
  await expect(page).toHaveURL(/sort=price_asc/);
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  await page.goBack();
  await expect(page).not.toHaveURL(/sort=/);
  await expect(page).toHaveURL(/q=kayak/);
  await expect(page.getByRole("searchbox", { name: "Search items" })).toHaveValue("kayak");
});

test("a city suggestion sets the search centre (nearest ZIP from our own centroids)", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await withFilters(page, async (scope) => {
    await scope.getByLabel("Or search near a city or ZIP code").fill("Omaha");
    await page.getByRole("option", { name: /Omaha/ }).click();
    await expect(scope.getByRole("button", { name: /Near ZIP 68132/ })).toBeVisible();
  });
  await expect(page).toHaveURL(/zip=68132/);
});

test("ZIP code sets the search centre; unknown ZIPs are explained", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await withFilters(page, async (scope) => {
    const zip = scope.getByLabel("Or search near a city or ZIP code");
    await zip.fill("00000");
    await scope.getByRole("button", { name: "Set", exact: true }).click();
    await expect(scope.getByText("We don't have that ZIP code.")).toBeVisible();
    await zip.fill("68512");
    await scope.getByRole("button", { name: "Set", exact: true }).click();
    await expect(scope.getByRole("button", { name: /Near ZIP 68512/ })).toBeVisible();
  });
  await expect(page).toHaveURL(/zip=68512/);
  await expect(status(page)).toHaveText("1 rental near ZIP 68512");
  await expect(cards(page).first().getByRole("link", { name: "Drill press" })).toBeVisible();

  await page.reload();
  await expect(status(page)).toHaveText("1 rental near ZIP 68512");
});

test("empty state suggests wider dates or distance", async ({ page }) => {
  await gotoHydrated(page, "/search?q=zzzz");
  await expect(page.getByRole("heading", { name: "No items match" })).toBeVisible();
  await expect(page.getByText("Try wider dates or distance.")).toBeVisible();
  await expectNoA11yViolations(page);
});

test("error state offers a retry", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/search-fail`, { data: { count: 2 } });
  await page.goto("/search");
  const alert = page.getByRole("alert").filter({ hasText: "Couldn't load results" });
  await expect(alert).toBeVisible({ timeout: 15_000 });
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(cards(page).first()).toBeVisible();
});

test("map toggles on demand, in the URL, with approximate areas only", async ({ page }) => {
  await page.route("https://tiles.openfreemap.org/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  const bodies: string[] = [];
  page.on("response", async (res) => {
    if (res.url().includes("/api/search?")) bodies.push(await res.text());
  });

  await gotoHydrated(page, "/search");
  await expect(cards(page).first()).toBeVisible();
  await expect(page.getByTestId("search-map")).toHaveCount(0);

  await page.getByRole("button", { name: "Show map" }).click();
  await expect(page).toHaveURL(/view=map/);
  await expect(page.getByTestId("search-map")).toBeVisible();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  await expectNoA11yViolations(page);

  expect(bodies.join("")).not.toMatch(/address|street/i);

  await page.getByRole("button", { name: "Hide map" }).click();
  await expect(page).not.toHaveURL(/view=map/);
  await expect(page.getByTestId("search-map")).toHaveCount(0);
});

test("a signed-out heart goes to sign-in and returns to the same search", async ({
  page,
  request,
}) => {
  await seedUser(request, { email: "heart@example.com", name: "Hana Heart", onboarded: true });
  await gotoHydrated(page, "/search?cat=tools&sort=price_asc");
  await expect(cards(page).first()).toBeVisible();
  await clickReady(cards(page).first().getByRole("button", { name: /^Save / }));

  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsearch%3Fcat%3Dtools%26sort%3Dprice_asc/);
  await page.getByLabel("Email").fill("heart@example.com");
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await expect(page.getByText("Check your inbox")).toBeVisible();
  const mail = await lastEmail(request, "heart@example.com");
  await page.getByLabel("6-digit code").fill(mail.token);
  await page.getByRole("button", { name: "Verify code" }).click();

  await expect(page).toHaveURL(/\/search\?cat=tools&sort=price_asc/);
  await expect(cards(page).first()).toBeVisible();
  const heart = cards(page)
    .first()
    .getByRole("button", { name: /^Save / });
  await expect(heart).toHaveAttribute("aria-pressed", "false");
  await clickReady(heart);
  await expect(heart).toHaveAttribute("aria-pressed", "true");

  await page.reload();
  await expect(
    cards(page)
      .first()
      .getByRole("button", { name: /^Save / }),
  ).toHaveAttribute("aria-pressed", "true");
  await clickReady(cards(page).first().getByRole("button", { name: /^Save / }));
  await expect(
    cards(page)
      .first()
      .getByRole("button", { name: /^Save / }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("results page and filter sheet pass axe", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await expect(cards(page).first()).toBeVisible();
  await expectNoA11yViolations(page);
  if ((page.viewportSize()?.width ?? 1280) < 1024) {
    await page.getByRole("button", { name: /^Filters/ }).click();
    await expect(page.getByRole("dialog", { name: "Filters" })).toBeVisible();
    await expectNoA11yViolations(page);
  }
});

test("a listing that opens later shows Available from; closed listings stay out", async ({ page }) => {
  await gotoHydrated(page, "/search?q=hedge");
  const card = cards(page).filter({ hasText: "Hedge trimmer" });
  await expect(card.getByTestId("available-from")).toHaveText(/^Available from [A-Z][a-z]{2} \d{1,2}$/);
  await gotoHydrated(page, "/search?q=canoe");
  await expect(cards(page)).toHaveCount(0);
  await gotoHydrated(page, "/search?q=drill");
  await expect(cards(page).first().getByTestId("available-from")).toHaveCount(0);
});
