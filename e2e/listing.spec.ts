import { expect, test, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, gotoHydrated, pickRange, resetMock } from "./helpers";

// Mock fixtures (e2e/mock-supabase/server.mjs): service fee 10%, tax 7% on rental + fee,
// hold is per unit ($15 for the drill), tiers 5% (3+ days) / 10% (7+ days). Days = return date − pickup date, minimum 1.
const lid = (n: number) => `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const DRILL = lid(1); // $15/day, 3 units, pickup only
const WASHER = lid(2); // blocked 2027-03-10 → 2027-03-12
const LADDER = lid(4); // $25/day, 1 unit, delivery from $15

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

async function pickDates(page: Page, start: string, end: string) {
  await pickRange(page, start, end);
}
const total = (page: Page) => page.getByTestId("quote-total");
const book = (page: Page) => page.getByRole("button", { name: /Add dates|Book for/ });
const bookLink = (page: Page) => page.getByRole("link", { name: /^Book for / });
/** Quote lines stay visible once dates have been priced. */
const openQuote = (page: Page) => expect(page.getByTestId("quote-details")).toBeVisible();

test("booking card prices from POST /api/quote and updates on every change", async ({ page }) => {
  await gotoHydrated(page, `/listings/${DRILL}`);
  await expect(page.getByRole("heading", { level: 1, name: "Cordless drill" })).toBeVisible();
  await expect(page.getByText("Pick your dates to see the total.")).toBeVisible();
  await expect(book(page)).toBeDisabled();

  const first = page.waitForRequest((r) => r.url().endsWith("/api/quote") && r.method() === "POST");
  await pickDates(page, "2027-03-10", "2027-03-11");
  expect((await first).postDataJSON()).toEqual({
    listingId: DRILL,
    startDate: "2027-03-10",
    endDate: "2027-03-11",
    quantity: 1,
    handoff: "pickup",
  });
  // 1500 + 150 fee + 116 tax (7% of 1650 = 115.5)
  await expect(total(page)).toHaveText("$17.66");
  await expect(page.getByTestId("rental-span")).toHaveText("Total for 1 day");
  await openQuote(page);
  await expect(page.getByText("Rental · 1 unit · 1 day")).toBeVisible();
  await expect(page.getByTestId("discount-badge")).toHaveText("10% off 7+ days");
  await expect(page.getByText("Free cancellation until Mar 8")).toBeVisible();
  await expect(page.getByText(/A \$15\.00 security hold is placed a day before pickup/)).toBeVisible();
  await expect(page.getByText(/won't be charged until you confirm/)).toBeVisible();

  await page.getByLabel("Quantity").fill("3");
  await expect(page.getByText("Rental · 3 units · 1 day")).toBeVisible();
  await expect(total(page)).toHaveText("$52.97");

  // Mar 10 → Mar 17 = 7 days × 3 units: 31500 − 3150 discount + 2835 fee + 2183 tax
  await pickDates(page, "2027-03-10", "2027-03-17");
  await expect(page.getByTestId("rental-span")).toHaveText("Total for 7 days");
  await expect(page.getByTestId("quote-details").getByText("Multi-day discount", { exact: true })).toBeVisible();
  await expect(total(page)).toHaveText("$333.68");
  await expect(bookLink(page)).toHaveAttribute(
    "href",
    `/book/${DRILL}/review?start=2027-03-10&end=2027-03-17&qty=3&handoff=pickup`,
  );

  await page.getByLabel("Quantity").fill("4");
  await expect(page.getByLabel("Quantity")).toHaveValue("3");
  await expect(page.getByRole("button", { name: "One more" })).toBeDisabled();
});

test("delivery adds a from-priced trip fee", async ({ page }) => {
  await gotoHydrated(page, `/listings/${LADDER}`);
  // One unit: no quantity control; handoff is a two-option segmented control.
  await expect(page.getByLabel("Quantity")).toHaveCount(0);
  await expect(page.getByRole("radio", { name: /Pickup/ })).toBeVisible();
  await pickDates(page, "2027-03-10", "2027-03-11");
  await expect(total(page)).toHaveText("$29.43"); // 2500 + 250 + 193 (7% of 2750 = 192.5)
  await openQuote(page);
  await page.getByRole("radio", { name: /Delivery/ }).click();
  await expect(page.getByText("from $15.00")).toBeVisible();
  await expect(total(page)).toHaveText("$44.43"); // + 1500 delivery (not taxed)
});

test("pickup-only listings show one handoff line instead of a delivery card", async ({ page }) => {
  await gotoHydrated(page, `/listings/${DRILL}`);
  await expect(page.getByRole("radio", { name: /Delivery/ })).toHaveCount(0);
  await expect(page.getByText(/Pickup near .+/)).toBeVisible();
});

test("unavailable dates and sold out block booking", async ({ page, request }) => {
  // The calendar only disables days it knows about; a hold can still make a picked range fail.
  await request.post(`${MOCK}/__mock/quote-blocked`, {
    data: { startsOn: "2027-03-11", endsOn: "2027-03-12" },
  });
  await gotoHydrated(page, `/listings/${DRILL}`);
  await pickDates(page, "2027-03-10", "2027-03-12");
  await expect(page.getByText("These dates aren't available")).toBeVisible();
  await expect(book(page)).toBeDisabled();

  await request.post(`${MOCK}/__mock/quote-blocked`, { data: {} });
  await request.post(`${MOCK}/__mock/units`, { data: { listingId: DRILL, unitsAvailable: 0 } });
  await gotoHydrated(page, `/listings/${DRILL}`);
  await pickDates(page, "2027-04-01", "2027-04-02");
  await expect(page.getByText("Sold out for these dates")).toBeVisible();
  await expect(book(page)).toBeDisabled();
});

test("quote failure shows a retry that recovers", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/quote-fail`, { data: { count: 2 } });
  await gotoHydrated(page, `/listings/${DRILL}`);
  await pickDates(page, "2027-03-10", "2027-03-11");
  await expect(page.getByText("We couldn't get a price")).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(total(page)).toHaveText("$17.66");
});

test("unknown listing shows the unavailable state", async ({ page }) => {
  await page.goto(`/listings/${lid(999)}`);
  await expect(page.getByRole("heading", { name: "This listing isn't available" })).toBeVisible();
});

test("SEO: title, description, Open Graph and Product structured data", async ({ page }) => {
  await page.goto(`/listings/${DRILL}`);
  await expect(page).toHaveTitle("Cordless drill · YBuy");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    /^\$15\/day · Dundee\. A well-kept cordless drill/,
  );
  await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
    "content",
    "Cordless drill",
  );
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    /\/listings\/5eed0000/,
  );
  const ld = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent()) ?? "",
  );
  expect(ld).toMatchObject({
    "@type": "Product",
    name: "Cordless drill",
    offers: { price: "15.00", priceCurrency: "USD", priceSpecification: { unitCode: "DAY" } },
  });
});

test("detail cards, owner card and mobile sticky bar", async ({ page }) => {
  await gotoHydrated(page, `/listings/${WASHER}`);
  await expect(page.getByRole("heading", { name: "Lent by Maya L." })).toBeVisible();
  await expect(page.getByRole("region", { name: "Availability" }).getByText(/Mar 10\s–\s12, 2027/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Similar" }).getByRole("link", { name: "Cordless drill" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Specifications" })).toBeVisible();
  await expect(page.getByRole("tab")).toHaveCount(0);

  const bar = page.getByRole("region", { name: "Booking actions" });
  await expect(bar.getByRole("button", { name: /Add dates/ })).toBeInViewport();
});

test("listing page has no axe violations (with an estimate showing)", async ({ page }) => {
  await gotoHydrated(page, `/listings/${LADDER}`);
  await pickDates(page, "2027-03-10", "2027-03-16");
  await expect(total(page)).toBeVisible();
  await expectNoA11yViolations(page);
});

test("a listing that opens later says when it is available", async ({ page }) => {
  await gotoHydrated(page, `/listings/${lid(14)}`);
  await expect(page.getByText(/^Available from [A-Z][a-z]{2} \d{1,2}$/).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Hedge trimmer" })).toBeVisible();
});

test("a closed listing shows as unavailable and can't be booked", async ({ page }) => {
  await gotoHydrated(page, `/listings/${lid(15)}`);
  await expect(page.getByRole("heading", { name: "Vintage canoe" })).toBeVisible();
  await expect(page.locator("header").getByText("Not available", { exact: true })).toBeVisible();
  await expect(page.getByText("This listing isn't available right now")).toBeVisible();
  await expect(page.getByRole("link", { name: "Find something similar" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Booking" })).toHaveCount(0);
  await expect(book(page)).toHaveCount(0);
  await expectNoA11yViolations(page);
});
