import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickReady, clickUntilUrl, expectAfterRefresh, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Owner dashboard (Phase 7) against the mock Supabase. Listings come from the wizard's in-memory
// store, so pause / archive hit the same stand-ins the wizard spec uses. Owner scoping of bookings
// and auctions is covered by supabase/tests/dashboards.test.ts.

const EMAIL = "owner@example.com";
const uid = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const ownerBooking = (over: Record<string, unknown> = {}) => ({
  id: uid(1),
  listingId: uid(50),
  listingTitle: "Cordless drill",
  renterName: "Rita R.",
  status: "confirmed",
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  quantity: 2,
  handoff: "pickup",
  windows: [],
  ...over,
});

async function openOwner(page: Page, request: APIRequestContext, seed: Record<string, unknown> = {}) {
  const { id: ownerId } = await seedUser(request, { email: EMAIL, onboarded: true });
  for (const l of [
    { title: "Cordless drill", status: "published" },
    { title: "Camping tent", status: "draft" },
    { title: "Paused ladder", status: "paused" },
  ]) {
    await request.post(`${MOCK}/__mock/owner-listing`, { data: { ownerId, ...l } });
  }
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId: ownerId, ...seed } });
  await signInWithEmailCode(page, request, EMAIL, "/owner");
  await waitForHeader(page);
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("summary and listings list with status and actions", async ({ page, request }) => {
  await openOwner(page, request, { pendingEarningsCents: 12500, ownerBookings: [ownerBooking()] });
  await expect(page.getByRole("heading", { name: "Your activity" })).toBeVisible();
  await expect(page.getByTestId("stat-Upcoming bookings")).toHaveText("1");
  await expect(page.getByTestId("stat-Listings")).toHaveText("3");
  await expect(page.getByTestId("stat-Pending earnings")).toHaveText("$125.00");
  await expect(page.getByText("Payouts start once enabled")).toBeVisible();

  await expect(page.getByTestId("owner-listing")).toHaveCount(3);
  const drill = page.getByRole("article", { name: "Cordless drill" });
  await expect(drill).toContainText("Published");
  await expect(drill.getByRole("link", { name: "Edit Cordless drill" })).toBeVisible();
  const tent = page.getByRole("article", { name: "Camping tent" });
  await expect(tent).toContainText("Draft");
  await expect(tent.getByRole("button", { name: "Delete draft Camping tent" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test("owner can open listing management from the listing card", async ({ page, request }) => {
  await openOwner(page, request);
  await page.getByRole("article", { name: "Cordless drill" }).getByRole("link", { name: "Cordless drill", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Cordless drill" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Bookings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Bidding" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit availability and blocked dates" })).toBeVisible();
});

test("pause moves a published listing to paused", async ({ page, request }) => {
  await openOwner(page, request);
  const drill = page.getByRole("article", { name: "Cordless drill" });
  await clickReady(drill.getByRole("button", { name: "Pause Cordless drill" }));
  await drill.getByRole("button", { name: "Confirm pause" }).click();
  await expectAfterRefresh(page, () =>
    expect(page.getByRole("article", { name: "Cordless drill" })).toContainText("Paused", { timeout: 3_000 }),
  );
});

test("bookings show the renter as first name and last initial", async ({ page, request }) => {
  await openOwner(page, request, {
    ownerBookings: [
      ownerBooking({
        handoff: "delivery",
        windows: [{ leg: "drop_off", date: "2099-03-10", start: "09:00", end: "12:00", timezone: "America/Chicago" }],
      }),
    ],
  });
  await page.getByRole("navigation", { name: "Owner sections" }).getByRole("link", { name: "Bookings" }).click();
  const row = page.getByTestId("owner-booking");
  await expect(row).toContainText("Rita R.");
  await expect(row).toContainText("Mar 10 – Mar 12");
  await expect(row).toContainText("2 units");
  await expect(row).toContainText("Drop-off Mar 10, 9am–12pm");
  await expect(row).toContainText("Confirmed");
});

test("auctions show status, current bid and end time; empty states render", async ({ page, request }) => {
  await openOwner(page, request, {
    ownerAuctions: [
      {
        auctionId: uid(80),
        listingId: uid(50),
        listingTitle: "Cordless drill",
        phase: "live",
        startingPriceCents: 1000,
        currentBidCents: 1300,
        bidCount: 3,
        startsAt: "2099-01-01T00:00:00Z",
        endsAt: "2099-01-02T00:00:00Z",
      },
    ],
  });
  const nav = page.getByRole("navigation", { name: "Owner sections" });
  await clickUntilUrl(page, nav.getByRole("link", { name: "My auctions" }), /section=auctions/);
  const row = page.getByTestId("owner-auction");
  await expect(row).toContainText("Live");
  await expect(row).toContainText("Current bid $13.00 · 3 bids");
  await expect(row).toContainText("Ends");
  await expect(page.getByTestId("stat-Auctions running")).toHaveText("1");
  await clickUntilUrl(page, nav.getByRole("link", { name: "Bookings" }), /section=bookings/);
  await expect(page.getByRole("heading", { name: "No bookings yet" })).toBeVisible();
});

const isoIn = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA");

test("a closed listing shows Reopen; one tap makes it live again for the same length", async ({ page, request }) => {
  const { id: ownerId } = await seedUser(request, { email: EMAIL, onboarded: true });
  const res = await request.post(`${MOCK}/__mock/owner-listing`, {
    data: { ownerId, title: "Old canoe", status: "closed", opensOn: isoIn(-15), closesOn: isoIn(-1) },
  });
  const { id } = (await res.json()) as { id: string };
  await signInWithEmailCode(page, request, EMAIL, "/owner");
  await waitForHeader(page);

  const canoe = page.getByRole("article", { name: "Old canoe" });
  await expect(canoe).toContainText("Closed");
  await expect(canoe).toContainText("This listing closed. Reopen it for another window with the same details.");
  await expect(canoe.getByRole("link", { name: "Open dates for bids" })).toHaveCount(0);
  await expectNoA11yViolations(page);

  await clickReady(canoe.getByRole("button", { name: "Reopen Old canoe" }));
  // No confirmation dialog: reopening only starts a new window.
  await expectAfterRefresh(page, () =>
    expect(page.getByRole("article", { name: "Old canoe" })).toContainText("Published", { timeout: 3_000 }),
  );
  const state = (await (await request.get(`${MOCK}/__mock/owner-state`)).json()) as {
    listings: { id: string; status: string; opens_on: string; closes_on: string }[];
  };
  const l = state.listings.find((x) => x.id === id);
  expect(l?.status).toBe("published");
  expect(l?.opens_on).toBe(isoIn(0));
  expect(l?.closes_on).toBe(isoIn(14)); // the old window was 15 days long
});

test("a live listing offers bidding; held earnings show a payout banner", async ({ page, request }) => {
  const { id: ownerId } = await seedUser(request, { email: EMAIL, onboarded: true });
  const res = await request.post(`${MOCK}/__mock/owner-listing`, {
    data: { ownerId, title: "Cordless drill", status: "published", payouts: false },
  });
  const { id } = (await res.json()) as { id: string };
  await request.post(`${MOCK}/__mock/earnings`, {
    data: {
      userId: ownerId,
      summary: {
        pendingCents: 0, scheduledCents: 0, nextEligibleAt: null, accruingCents: 8000, onHoldCents: 0,
        paidCents: 0, paidLast30Cents: 0, deductionsCents: 0, payoutsEnabled: false, cancelReview: false,
      },
    },
  });
  await signInWithEmailCode(page, request, EMAIL, "/owner");
  await waitForHeader(page);
  await expect(page.getByText("$80.00 is waiting for you")).toBeVisible();
  await expect(page.getByRole("button", { name: "Set up payouts" })).toBeVisible();
  await page
    .getByRole("article", { name: "Cordless drill" })
    .getByRole("link", { name: "Open dates for bids" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/owner/listings/${id}/bidding`));
  await expect(page.getByRole("heading", { name: "Open dates for bids" })).toBeVisible();
  await expect(page).toHaveTitle(/Open dates for bids/);
  await expectNoA11yViolations(page);
});

test("no payout banner when nothing is waiting", async ({ page, request }) => {
  await openOwner(page, request);
  await expect(page.getByText(/is waiting for you/)).toHaveCount(0);
});
