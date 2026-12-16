import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { gotoHydrated, pickRange, resetMock, signInWithEmailCode } from "./helpers";

const section = (page: Page, name: string) => page.getByRole("region", { name });

const customerRoutes = [
  "/",
  "/sign-in",
  "/search",
  "/safety",
  "/requests",
  "/payments/due",
  "/wishlist",
  "/users/user-1",
  "/bookings/booking-1/success",
  "/bookings/booking-1/receipt",
  "/bookings/booking-1/messages",
  "/owner/listings/listing-1/live",
  "/owner/listings/listing-1/edit",
  "/bookings/booking-1/confirm/pickup",
  "/owner/listings/listing-1/bidding",
  "/bookings/booking-1/cancelled",
  "/owner/listings/new",
  "/owner/earnings",
  "/bookings/booking-1",
  "/activity",
  "/account",
  "/book/listing-1/review",
  "/owner/become",
  "/bids",
  "/onboarding",
  "/help",
  "/legal/terms",
  "/legal/privacy",
  "/notifications",
  "/messages",
  "/listings/listing-1",
  "/listings/listing-1/bid",
];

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

test("category chips come from the categories and open a filtered search", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "home@example.com");
  await gotoHydrated(page, "/");
  const chips = page.getByTestId("category-chips").getByRole("link");
  await expect(chips.first()).toBeVisible();
  expect(await chips.count()).toBeGreaterThan(2);
  await page.getByTestId("category-chips").getByRole("link", { name: "Outdoors" }).click();
  await expect(page).toHaveURL(/\/search\?cat=outdoors/);
});

test("category tiles stay compact at desktop width", async ({ page, request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1280");
  await signInWithEmailCode(page, request, "home@example.com");
  await gotoHydrated(page, "/");
  const tile = page.getByTestId("category-chips").getByRole("link").first();
  await expect(tile).toBeVisible();
  const bounds = await tile.boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.width).toBeLessThanOrEqual(150);
  expect(bounds!.height).toBeLessThanOrEqual(110);
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
});

test("category tiles display loaded photos", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "home@example.com");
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

test("sections show real listings; Live bidding has only bidding listings", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "home@example.com");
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

test("each section has its own loading, empty and error state", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "home@example.com");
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

test("a failed section can be retried", async ({ page, request }) => {
  await signInWithEmailCode(page, request, "home@example.com");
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
  await expect(section(page, "Near you").getByRole("article").first()).toBeVisible();
  await expectNoA11yViolations(page);
});

test("home page does not overflow horizontally", async ({ page }) => {
  await gotoHydrated(page, "/");
  await expect(section(page, "Near you").getByRole("article").first()).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});

test("signed-out home puts the hero before nearby listings and explains renting", async ({ page }) => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoHydrated(page, "/");
    const near = section(page, "Near you");
    await expect(near.getByRole("article").first()).toBeVisible();
    const hero = section(page, "Someone on your street already owns it.");
    const nearBox = await near.boundingBox();
    const heroBox = await hero.boundingBox();
    const howBox = await page.getByText("How renting works", { exact: true }).boundingBox();
    expect(nearBox).not.toBeNull();
    expect(heroBox).not.toBeNull();
    expect(howBox).not.toBeNull();
    expect(heroBox!.y).toBeLessThan(nearBox!.y);
    expect(nearBox!.y).toBeLessThan(howBox!.y);
    await expect(near.getByRole("article")).toHaveCount(4);
    for (const name of ["Popular", "Live bidding", "Got a drill in the garage?", "Why it's safe"]) {
      await expect(section(page, name)).toHaveCount(0);
    }
    await expect(page.getByTestId("category-chips")).toHaveCount(0);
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

test("home and listing hydrate without mismatched content", async ({ page, context, baseURL }) => {
  const errors: string[] = [];
  if (!baseURL) throw new Error("Playwright baseURL is required");
  await context.addCookies([
    {
      name: "ybuy_loc",
      value: encodeURIComponent(JSON.stringify({ city: "Omaha", zip: "68102" })),
      url: baseURL,
    },
  ]);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  for (const route of ["/search", "/", "/listings/5eed0000-0000-4000-8000-000000000001"]) {
    await gotoHydrated(page, route);
    await page.waitForTimeout(500);
  }
  expect(errors.filter((error) => /hydrat|#418|did not match|didn't match|server rendered/i.test(error))).toEqual([]);
});

test("page titles contain the brand once", async ({ page }) => {
  for (const route of ["/", "/listings/5eed0000-0000-4000-8000-000000000001"]) {
    await gotoHydrated(page, route);
    expect((await page.title()).match(/YBuy/gi)).toHaveLength(1);
  }
});

test("signed-out home keeps the same reading and visual order", async ({ page }) => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoHydrated(page, "/");
    const near = section(page, "Near you");
    await expect(near.getByRole("article").first()).toBeVisible();
    await expect(page.getByText("Email verification", { exact: true })).toBeVisible();
    const heroPrecedesListings = await near.evaluate((node) => {
      const hero = document.getElementById("home-hero-heading");
      if (!hero) throw new Error("Home hero not found");
      return Boolean(hero.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(heroPrecedesListings).toBe(true);
    const nearBox = await near.boundingBox();
    const heroBox = await page.getByRole("region", { name: "Someone on your street already owns it." }).boundingBox();
    expect(nearBox).not.toBeNull();
    expect(heroBox).not.toBeNull();
    expect(heroBox!.y).toBeLessThan(nearBox!.y);
  }
});

test("capture signed-out welcome parity", async ({ page }) => {
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await gotoHydrated(page, "/");
    await expect(section(page, "Near you").getByRole("article")).toHaveCount(4);
    await page.screenshot({ path: `.logs/parity/v2/app-${width}.png`, fullPage: true, animations: "disabled" });
    await page.goto("/ybuy-customer-prototype.html");
    await expect(page.getByText("How renting works", { exact: true })).toBeVisible();
    await page.screenshot({ path: `.logs/parity/v2/prototype-${width}.png`, fullPage: true, animations: "disabled" });
  }
});

for (const width of [375, 1280]) {
  for (const route of customerRoutes) {
    test(`${route} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await gotoHydrated(page, route);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      expect(overflow, `${route} overflows at ${width}px`).toBe(false);

      if (width === 375) {
        const undersized = await page
          .locator("button:visible, input:visible, textarea:visible, [role=button]:visible, a[href]:visible")
          .evaluateAll((elements) => {
            const { scrollX, scrollY } = window;
            const undersized = elements.flatMap((element) => {
              if (element.matches('a[href="#main"]') || element.closest("p") && element.matches("a")) return [];
              let rect = element.getBoundingClientRect();
              const article = element.matches("a") ? element.closest("article") : null;
              const pseudo = getComputedStyle(element, "::after");
              if (article && pseudo.content !== "none" && pseudo.position === "absolute" &&
                  pseudo.pointerEvents !== "none") {
                article.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
                const card = article.getBoundingClientRect();
                const points: [number, number][] = [
                  [card.left + 12, card.top + card.height / 2],
                  [card.left + card.width / 2, card.top + card.height / 2],
                  [card.left + 12, card.bottom - 12],
                ];
                if (points.some(([x, y]) => document.elementFromPoint(x, y)?.closest("a") === element)) {
                  rect = card;
                }
              }
              if (rect.width >= 44 && rect.height >= 44) return [];
              const label =
                element.getAttribute("aria-label") ||
                element.textContent?.trim().replace(/\s+/g, " ").slice(0, 40) ||
                element.tagName.toLowerCase();
              return [`${label} (${Math.round(rect.width)}x${Math.round(rect.height)})`];
            });
            window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
            return undersized;
          });
        expect(undersized, `${route} has targets below 44px`).toEqual([]);
      }

      await page.keyboard.press("Tab");
      const focusVisible = await page.evaluate(() => {
        const element = document.activeElement;
        if (!(element instanceof HTMLElement) || !element.matches(":focus-visible")) return false;
        const style = getComputedStyle(element);
        return (
          (style.outlineStyle !== "none" && style.outlineWidth !== "0px") ||
          style.boxShadow !== "none"
        );
      });
      expect(focusVisible, `${route} has no visible keyboard focus at ${width}px`).toBe(true);
    });
  }
}
