import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { gotoHydrated, MOCK, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Mock auctions (e2e/mock-supabase/server.mjs): $1 increment, 3 bids each, a bid in the last
// 2 minutes adds 2 minutes, the winner gets 60 minutes to pay. Realtime isn't mocked, so the page
// falls back to polling (every 5 s while live), which is what these tests rely on.
const lid = (n: number) => `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const KAYAK = lid(6); // bidding enabled, $45/day
const BID_URL = `/listings/${KAYAK}/bid`;

async function createAuction(
  request: APIRequestContext,
  o: { endsIn?: number; startsIn?: number; startingPriceCents?: number; capCents?: number; floorCents?: number } = {},
) {
  const res = await request.post(`${MOCK}/__mock/auction`, { data: { listingId: KAYAK, ...o } });
  return ((await res.json()) as { id: string }).id;
}

const otherBidder = (request: APIRequestContext, auctionId: string, amountCents: number) =>
  request.post(`${MOCK}/__mock/auction/bid`, { data: { auctionId, amountCents } });

async function signInToAuction(page: Page, request: APIRequestContext, email: string) {
  await seedUser(request, { email, onboarded: true });
  await signInWithEmailCode(page, request, email, BID_URL);
  await expect(page.getByRole("heading", { level: 1, name: "Two person kayak" })).toBeVisible();
  await waitForHeader(page);
}

const bidField = (page: Page) => page.getByLabel("Your daily bid");
const announcer = (page: Page) => page.getByTestId("bid-announcer");

async function placeBid(page: Page, dollars: string) {
  await bidField(page).fill(dollars);
  await page.getByRole("button", { name: "Place bid" }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm your bid" });
  await expect(dialog).toContainText("You're only charged if you win.");
  await dialog.getByRole("button", { name: "Confirm bid" }).click();
  await expect(dialog).toBeHidden();
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("placing a bid: server minimum, confirmation, leading, bids left, server errors", async ({
  page,
  request,
}) => {
  const auctionId = await createAuction(request, { startingPriceCents: 1000 });
  await otherBidder(request, auctionId, 1200);
  await signInToAuction(page, request, "bidder@example.com");

  await expect(page.getByTestId("highest-bid")).toHaveText("$12/day");
  await expect(page.getByText("Minimum next bid $13/day")).toBeVisible();
  await expect(bidField(page)).toHaveValue("13.00");
  await expect(page.getByTestId("bids-left")).toHaveText("Bids left: 3 of 3");
  await expect(page.getByTestId("pickup-only")).toContainText("Pickup only");
  await expect(page.getByText("You're only charged if you win.").first()).toBeVisible();
  await expectNoA11yViolations(page);

  // Below the minimum: the server refuses and the page shows its message and minimum.
  await placeBid(page, "12.50");
  await expect(bidField(page)).toHaveAccessibleDescription(/below the minimum.*\$13\/day/);

  await placeBid(page, "14");
  await expect(page.getByRole("status").filter({ hasText: "You're leading at $14/day" })).toBeVisible();
  await expect(page.getByTestId("bids-left")).toHaveText("Bids left: 2 of 3");
  await expect(page.getByTestId("highest-bid")).toHaveText("$14/day");
  await expect(page.getByTestId("bid-history")).toContainText("You");
  await expect(announcer(page)).toContainText(/Bid placed at \$14\/day|You're the highest bidder/);
});

test("outbid by a second bidder: the page updates and announces it", async ({ page, request }) => {
  const auctionId = await createAuction(request);
  await signInToAuction(page, request, "outbid@example.com");
  await placeBid(page, "10");
  await expect(page.getByText("You're leading at $10/day")).toBeVisible();

  await otherBidder(request, auctionId, 1500);
  await expect(page.getByRole("status").filter({ hasText: "You've been outbid" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("highest-bid")).toHaveText("$15/day");
  await expect(bidField(page)).toHaveValue("16.00");
  await expect(announcer(page)).toContainText("You've been outbid");
});

test("a late bid extends bidding and shows the extension notice", async ({ page, request }) => {
  await createAuction(request, { endsIn: 90 });
  await signInToAuction(page, request, "sniper@example.com");
  await expect(page.getByTestId("extended-notice")).toHaveCount(0);
  await placeBid(page, "10");
  await expect(page.getByTestId("extended-notice")).toContainText("Bidding extended.");
  await expect(announcer(page)).toContainText("Bidding extended");
});

test("winner: Pay now, extras priced by the server, then Stripe Checkout", async ({
  page,
  request,
}) => {
  test.slow(); // spans the bid page, the pay dialog, Stripe and back
  const auctionId = await createAuction(request);
  await signInToAuction(page, request, "winner@example.com");
  await placeBid(page, "20");
  await request.post(`${MOCK}/__mock/auction/end`, { data: { auctionId } });
  await page.reload();

  await expect(page.getByText("You won at $20/day")).toBeVisible();
  await expect(page.getByText(/left to start payment/)).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole("button", { name: "Pay now" }).click();
  const dialog = page.getByRole("dialog", { name: "Pay for your rental" });
  const total = dialog.getByTestId("pay-total");
  await expect(dialog.getByTestId("pay-pickup-only")).toContainText("Pickup only");
  // 2 days × $20 + 10% fee + 7% tax on both.
  await expect(total).toHaveText("$47.08", { timeout: 15_000 });
  await dialog.getByRole("switch", { name: "Damage protection" }).click();
  await expect(total).toHaveText("$51.08"); // + 10% of the rental, untaxed
  await dialog.getByRole("button", { name: "Continue to payment" }).click();

  await expect(page.getByRole("heading", { name: "Mock Stripe Checkout" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("stripe-amount")).toHaveText("Pay $51.08");
  await page.goBack();
  await expect(page.getByText(/Finish payment by/)).toBeVisible({ timeout: 10_000 });
});

test("owners can watch their auction but not bid on it", async ({ page, request }) => {
  const auctionId = await createAuction(request);
  await request.post(`${MOCK}/__mock/own`, { data: { listingId: KAYAK } });
  await signInToAuction(page, request, "owner@example.com");
  await expect(page.getByText("This is your auction")).toBeVisible();
  await expect(page.getByLabel("Your daily bid")).toHaveCount(0);
  const res = await page.request.post(`/api/auctions/${auctionId}/bids`, { data: { amountCents: 5000 } });
  expect(res.status()).toBe(403);
  expect(((await res.json()) as { error: string }).error).toBe("own_auction");
});

test("signed out: watching is public, Sign in to bid returns to the auction", async ({
  page,
  request,
}) => {
  await createAuction(request);
  await gotoHydrated(page, BID_URL);
  await expect(page.getByText("Watching live")).toBeVisible();
  await expect(page.getByLabel("Your daily bid")).toHaveCount(0);
  await page.getByRole("link", { name: "Sign in to bid" }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Flistings%2F.+%2Fbid/);

  await seedUser(request, { email: "late@example.com", onboarded: true });
  await signInWithEmailCode(page, request, "late@example.com", BID_URL);
  await expect(page).toHaveURL(new RegExp(`${BID_URL}$`));
  await expect(page.getByLabel("Your daily bid")).toBeVisible();
});

test("homepage Live bidding cards show the current bid and time left", async ({ page, request }) => {
  const auctionId = await createAuction(request, { endsIn: 2 * 3600 });
  await otherBidder(request, auctionId, 2500);
  await gotoHydrated(page, "/");
  const card = page
    .getByRole("region", { name: "Live bidding" })
    .getByRole("article")
    .filter({ hasText: "Two person kayak" });
  await expect(card.getByTestId("live-bid")).toContainText("Current bid $25/day", { timeout: 15_000 });
  await expect(card.getByTestId("live-bid")).toContainText(/1h 5\dm left|2h 0m left/);
  await expect(card.getByText("Pickup only").first()).toBeVisible();
  await expect(card.getByText("Delivery", { exact: true })).toHaveCount(0);
  await expect(card.getByRole("link", { name: "Two person kayak" })).toHaveAttribute("href", BID_URL);
});

test("the listing page shows the dates open for bids, Book now and pickup only", async ({ page, request }) => {
  await createAuction(request, { startingPriceCents: 3200, capCents: 6000, floorCents: 3200 });
  await gotoHydrated(page, `/listings/${KAYAK}`);
  const card = page.getByTestId("bid-dates-card");
  await expect(card).toContainText("Open for bids: Mar 10 – Mar 12", { timeout: 15_000 });
  await expect(card).toContainText("Bids start at $32/day");
  await expect(card).toContainText("Book now $60/day");
  await expect(card).toContainText("Bidding closes");
  await expect(card).toContainText("Pickup only on these dates");
  await expect(card.getByRole("link", { name: "See live bidding" })).toHaveAttribute("href", BID_URL);
});

test("Book now ends bidding at once and the bidder wins at the Book now price", async ({ page, request }) => {
  await createAuction(request, { startingPriceCents: 3200, capCents: 6000, floorCents: 3200 });
  await signInToAuction(page, request, "booknow@example.com");
  await expect(page.getByText(/Book now price \$60\/day/)).toBeVisible();
  await expect(page.getByText(/Pickup only on these dates/)).toBeVisible();
  await page.getByRole("button", { name: "Book now, $60/day" }).click();
  const dialog = page.getByRole("dialog", { name: "Book now" });
  await expect(dialog).toContainText("Bidding ends right away and the dates are yours.");
  await dialog.getByRole("button", { name: "Confirm bid" }).click();
  await expect(dialog).toBeHidden();
  await page.reload();
  await expect(page.getByText("You won at $60/day")).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay now" })).toBeVisible();
});
