import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickReady, gotoHydrated, lastEmail, pickRange, resetMock, seedUser } from "./helpers";

const cards = (page: Page) => page.getByRole("article");
const status = (page: Page) =>
  page.getByRole("status").filter({ hasText: /things nearby|Searching/ });

/** Filters and categories are visible on both desktop and mobile. */
async function withFilters(page: Page, fn: (scope: Locator) => Promise<void>) {
  await fn(page.locator("main"));
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("uses the detected place unless the URL specifies a location", async ({ page }) => {
  await page.route("**/api/location", (route) =>
    route.fulfill({ json: { place: { city: "Irving", zip: "75039" }, source: "ip", saved: false, recent: [] } }),
  );
  const search = page.waitForRequest((request) =>
    request.url().includes("/api/search?") && request.url().includes("zip=75039"),
  );
  await gotoHydrated(page, "/search");
  await search;
  await expect(status(page)).toContainText("Irving");

  const explicit = page.waitForRequest((request) =>
    request.url().includes("/api/search?") && request.url().includes("zip=68102"),
  );
  await page.goto("/search?zip=68102");
  await explicit;
  await expect(status(page)).toContainText("ZIP 68102");
});

test("shows results with the card details and a total", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await expect(cards(page)).toHaveCount(12);
  await expect(status(page)).toContainText("Omaha · 13 things nearby");
  await expect(page.getByRole("link", { name: "Saved (0)" })).toHaveAttribute("href", "/wishlist");
  await expect(
    page.getByRole("navigation", { name: "Search shortcuts" }).getByRole("link", {
      name: "Requests",
    }),
  ).toHaveAttribute("href", "/requests");
  const first = cards(page).first();
  await expect(first.getByRole("link", { name: "Extension ladder" })).toBeVisible();
  await expect(first.getByText("$25/day")).toBeVisible();
  await expect(first.getByText(/\d\.\d mi/)).toBeVisible();
  await expect(first.getByText("No reviews yet")).toHaveCount(0);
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
    await scope.getByRole("button", { name: "Delivery", exact: true }).click();
    await expect(page).toHaveURL(/delivery=1/);
    await scope.getByRole("button", { name: "Outdoors", pressed: false }).click();
  });
  await expect(page).toHaveURL(/cat=outdoors/);
  await expect(page).toHaveURL(/delivery=1/);
  await expect(status(page)).toContainText("2 things nearby");

  await page.reload();
  await expect(status(page)).toContainText("2 things nearby");
  await withFilters(page, async (scope) => {
    await expect(scope.getByRole("button", { name: "Delivery", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(scope.getByRole("button", { name: "Outdoors" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await scope.getByRole("button", { name: /^Clear filters/ }).click();
  });
  await expect(page).not.toHaveURL(/cat=|delivery=/);
  await expect(status(page)).toContainText("13 things nearby");
});

test("shared URLs apply every filter", async ({ page }) => {
  await gotoHydrated(page, "/search?cat=party&bidding=1");
  await expect(status(page)).toContainText("2 things nearby");
  await expect(cards(page).getByRole("link", { name: "Bounce house" })).toBeVisible();

  await page.goto("/search?max=20&sort=price_asc");
  await expect(status(page)).toContainText("4 things nearby");
  await expect(cards(page).first().getByRole("link", { name: "Camp stove kit" })).toBeVisible();
});

test("distance and date filters narrow the results", async ({ page }) => {
  await gotoHydrated(page, "/search?sort=price_desc");
  await withFilters(page, async (scope) => {
    await scope.getByRole("combobox", { name: "Distance" }).selectOption({ label: "Within 5 miles" });
  });
  await expect(page).toHaveURL(/dist=5/);
  await expect(status(page)).toContainText("7 things nearby");
  await expect(cards(page).getByRole("link", { name: "Pressure washer" })).toBeVisible();

  await withFilters(page, async (scope) => {
    await pickRange(page, "2027-03-11", "2027-03-12", scope);
  });
  await expect(page).toHaveURL(/from=2027-03-11&to=2027-03-12/);
  await expect(status(page)).toContainText("6 things nearby");
  await expect(cards(page).getByRole("link", { name: "Pressure washer" })).toHaveCount(0);
});

test("sorting and pagination update the URL", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await withFilters(page, async (scope) => {
    await scope.getByRole("combobox", { name: "Sort" }).selectOption({ label: "Lowest price" });
  });
  await expect(page).toHaveURL(/sort=price_asc/);
  await expect(cards(page).first().getByRole("link", { name: "Camp stove kit" })).toBeVisible();

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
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

  await withFilters(page, async (scope) => {
    await scope.getByRole("combobox", { name: "Sort" }).selectOption({ label: "Lowest price" });
  });
  await expect(page).toHaveURL(/sort=price_asc/);
  expect(await page.evaluate(() => history.length)).toBe(before + 1);
  await page.goBack();
  await expect(page).not.toHaveURL(/sort=/);
  await expect(page).toHaveURL(/q=kayak/);
  await expect(page.getByRole("searchbox", { name: "Search items" })).toHaveValue("kayak");
});

test("results filters offer distance choices, not a ZIP field", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await withFilters(page, async (scope) => {
    await expect(scope.getByLabel("Or search near a city or ZIP code")).toHaveCount(0);
    await scope.getByRole("combobox", { name: "Distance" }).selectOption({ label: "Any distance" });
  });
  await expect(page).toHaveURL(/dist=100/);
  await expect(status(page)).toContainText("14 things nearby");
});

test("empty state suggests wider dates or distance", async ({ page }) => {
  await gotoHydrated(page, "/search?q=zzzz");
  await expect(page.getByRole("heading", { name: "Nothing matches yet" })).toBeVisible();
  await expect(page.getByText(/Try another word, widen the distance/)).toBeVisible();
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

test("top-rated sort and max price update results; map areas open a preview", async ({ page }) => {
  await page.route("https://tiles.openfreemap.org/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  const bodies: string[] = [];
  page.on("response", async (res) => {
    if (res.url().includes("/api/search?")) bodies.push(await res.text());
  });

  await gotoHydrated(page, "/search");
  await withFilters(page, async (scope) => {
    await scope.getByRole("combobox", { name: "Sort" }).selectOption({ label: "Top rated" });
    await expect(page).toHaveURL(/sort=rating/);
    await scope.getByRole("combobox", { name: "Max price" }).selectOption("20");
  });
  await expect(page).toHaveURL(/max=20/);
  await expect(page).toHaveURL(/sort=rating/);
  await expect(cards(page).first().getByRole("link", { name: "Pop-up canopy" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search items" }).fill("pop-up canopy");
  await expect(page).toHaveURL(/q=pop-up/);
  await expect(cards(page)).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Pop-up canopy" })).toBeVisible();
  await expect(page.getByTestId("search-map")).toHaveCount(0);

  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page).toHaveURL(/view=map/);
  await expect(page.getByTestId("search-map")).toBeVisible();
  await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  const preview = page.getByTestId("map-pin-preview");
  await page.getByRole("button", { name: /^Pop-up canopy, / }).click();
  await expect(preview).toBeVisible();
  await expect(preview.getByRole("link", { name: "View" })).toHaveAttribute(
    "href",
    /\/listings\//,
  );
  await expectNoA11yViolations(page);

  expect(bodies.join("")).not.toMatch(/address|street/i);

  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page).not.toHaveURL(/view=map/);
  await expect(page.getByTestId("search-map")).toHaveCount(0);
});

test("three listings at the same location have separate visible map pins", async ({ page }) => {
  await page.route("https://tiles.openfreemap.org/**", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  );
  await page.route("**/api/search?**", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const template = body.results[0];
    if (!template) throw new Error("Search mock returned no listing to seed the map");
    body.results = [1, 2, 3].map((n) => ({
      ...template,
      id: `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      title: `Collision listing ${n}`,
      lat: 41.25,
      lng: -95.99,
    }));
    body.total = 3;
    await route.fulfill({ response, json: body });
  });
  await gotoHydrated(page, "/search");
  await page.getByRole("button", { name: "Map", exact: true }).click();
  const map = page.getByTestId("search-map");
  const pins = map.getByRole("button", { name: /^Collision listing \d, / });
  await expect(pins).toHaveCount(3);
  for (const pin of await pins.all()) await expect(pin).toBeVisible();
  await expect.poll(async () => {
    const bounds = await map.boundingBox();
    const boxes = await Promise.all((await pins.all()).map((pin) => pin.boundingBox()));
    if (!bounds || boxes.some((box) => !box)) return false;
    return boxes.every((box, i) => box !== null &&
      box.x >= bounds.x && box.y >= bounds.y &&
      box.x + box.width <= bounds.x + bounds.width &&
      box.y + box.height <= bounds.y + bounds.height &&
      boxes.every((other, j) => i === j || (other !== null &&
        (box.x + box.width <= other.x || other.x + other.width <= box.x ||
         box.y + box.height <= other.y || other.y + other.height <= box.y))));
  }).toBe(true);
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
  await expect(page.locator("[data-turnstile-ready=true]")).toBeVisible();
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

test("results page passes axe", async ({ page }) => {
  await gotoHydrated(page, "/search");
  await expect(cards(page).first()).toBeVisible();
  await expectNoA11yViolations(page);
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
