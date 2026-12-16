import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickUntilUrl, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Renter dashboard (Phase 7) against the mock Supabase. The mock serves only what a test seeded for
// the signed-in user; the real scoping and address rules are in supabase/tests/dashboards.test.ts.

const EMAIL = "renter@example.com";
const LISTING = "5eed0000-0000-4000-8000-000000000001";
const uid = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const booking = (n: number, over: Record<string, unknown> = {}) => ({
  id: uid(n),
  listingId: LISTING,
  listingTitle: `Folding tables ${n}`,
  photoPath: null,
  status: "confirmed",
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  quantity: 2,
  handoff: "pickup",
  windows: [],
  totalCents: 5890,
  expiresAt: null,
  paymentStatus: "paid",
  isAuction: false,
  nextAction: "prepare_handoff",
  tab: "upcoming",
  ...over,
});

const breakdown = {
  rentalCents: 5000,
  discountCents: 0,
  serviceFeeCents: 500,
  deliveryCents: 0,
  installationCents: 0,
  protectionCents: 0,
  taxCents: 390,
  totalCents: 5890,
};

const detail = (n: number, over: Record<string, unknown> = {}) => ({
  id: uid(n),
  listingId: LISTING,
  listingTitle: `Folding tables ${n}`,
  photoPath: null,
  ownerName: "Olivia O.",
  status: "confirmed",
  paymentStatus: "paid",
  expiresAt: null,
  confirmedAt: "2099-01-01T00:00:00Z",
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  quantity: 2,
  handoff: "pickup",
  windows: [],
  isAuction: false,
  nextAction: "prepare_handoff",
  breakdown,
  holdCents: 15000,
  extras: { protection: false, installation: false, deliveryType: null },
  pickup: {
    area: "Near Memorial Park",
    addressVisible: true,
    address: { street: "742 Evergreen Terrace", unit: null, city: "Omaha", region: "NE", postalCode: "68132" },
  },
  deliveryAddress: null,
  ...over,
});

/** Seeds the renter, signs in and returns their id so a test can re-seed after landing. */
async function openAs(
  page: Page,
  request: APIRequestContext,
  seed: Record<string, unknown>,
  path = "/activity/bookings",
): Promise<string> {
  const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, ...seed } });
  await signInWithEmailCode(page, request, EMAIL, path);
  await waitForHeader(page);
  return userId;
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("tabs show bookings, saved and bids with the right cards", async ({ page, request }) => {
  await openAs(page, request, {
    bookings: [
      booking(1),
      booking(2, {
        status: "pending_payment",
        nextAction: "continue_payment",
        paymentStatus: "unpaid",
        expiresAt: "2099-01-01T12:00:00Z",
      }),
      booking(3, { tab: "active", nextAction: "return_item" }),
      booking(4, { tab: "past", status: "cancelled", nextAction: "none" }),
    ],
    saved: [
      { listingId: LISTING, title: "Cordless drill", area: "Dundee", photoPath: null, dailyRateCents: 2500, savedAt: "2099-01-01T00:00:00Z" },
    ],
    bids: [
      {
        auctionId: uid(90),
        listingId: LISTING,
        listingTitle: "Kayak",
        photoPath: null,
        state: "outbid",
        paymentDue: false,
        offerExpiresAt: null,
        myBestCents: 1100,
        highestCents: 1300,
        endsAt: "2099-01-01T00:00:00Z",
      },
    ],
  });
  await expect(page.getByRole("heading", { name: "Your activity" })).toBeVisible();
  // Requests arrives in Phase 10: no empty tab for it.
  const tabs = page.getByRole("navigation", { name: "Rental sections" });
  await expect(tabs.getByRole("link")).toHaveText([/Upcoming/, /Active/, /Past/, /Saved/, /Bids/]);

  await expect(page.getByTestId("booking-card")).toHaveCount(2);
  const paid = page.getByRole("article", { name: "Folding tables 1" });
  await expect(paid).toContainText("Confirmed");
  await expect(paid).toContainText("Mar 10 – Mar 12");
  await expect(paid).toContainText("Pickup");
  await expect(paid).toContainText("$58.90");
  await expect(paid).toContainText("Need to cancel? Open the booking.");
  await expect(paid.getByRole("button", { name: "Cancel booking" })).toHaveCount(0);

  const pending = page.getByRole("article", { name: "Folding tables 2" });
  await expect(pending.getByRole("button", { name: "Continue to payment" })).toBeVisible();
  await expect(pending.getByRole("button", { name: "Cancel booking" })).toBeVisible();

  await tabs.getByRole("link", { name: /Active/ }).click();
  await expect(page.getByRole("article", { name: "Folding tables 3" })).toContainText("Return the item on time");
  await tabs.getByRole("link", { name: /Past/ }).click();
  await expect(page.getByRole("article", { name: "Folding tables 4" })).toContainText("Cancelled");
  await tabs.getByRole("link", { name: /Saved/ }).click();
  await expect(page.getByRole("article", { name: "Cordless drill" })).toBeVisible();
  await tabs.getByRole("link", { name: /Bids/ }).click();
  const bid = page.getByRole("article", { name: "Kayak" });
  await expect(bid).toContainText("Outbid");
  await expect(bid.getByRole("link", { name: "Open bid page" })).toHaveAttribute(
    "href",
    `/listings/${LISTING}/bid`,
  );
  await expectNoA11yViolations(page);
});

test("empty tab and pagination", async ({ page, request }) => {
  await openAs(page, request, { bookings: Array.from({ length: 12 }, (_, i) => booking(i + 1)) });
  await expect(page.getByTestId("booking-card")).toHaveCount(10);
  await expect(page.getByText("Page 1 of 2")).toBeVisible();
  await clickUntilUrl(page, page.getByRole("link", { name: "Next" }), /page=2/);
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await expect(page.getByTestId("booking-card")).toHaveCount(2);
  await page.goto("/activity?tab=active");
  await expect(page.getByRole("heading", { name: "Nothing rented right now" })).toBeVisible();
});

test("a second renter sees none of the first renter's bookings", async ({ page, request }) => {
  await openAs(page, request, { bookings: [booking(1)] });
  await expect(page.getByTestId("booking-card")).toHaveCount(1);
  await page.context().clearCookies();
  await seedUser(request, { email: "other@example.com", onboarded: true });
  await signInWithEmailCode(page, request, "other@example.com", "/activity/bookings");
  await expect(page.getByRole("heading", { name: "No upcoming rentals" })).toBeVisible();
});

test("booking detail: breakdown, hold note and the pickup address when paid", async ({ page, request }) => {
  const userId = await openAs(page, request, {});
  await request.post(`${MOCK}/__mock/dashboard`, {
    data: { userId, bookings: [booking(1)], details: { [uid(1)]: detail(1) } },
  });
  await page.goto(`/bookings/${uid(1)}`);
  await expect(page.getByRole("heading", { name: "Folding tables 1" })).toBeVisible();
  const lines = page.getByTestId("breakdown");
  await expect(lines).toContainText("Rental");
  await expect(lines).toContainText("Service fee");
  await expect(lines).toContainText("Tax");
  await expect(lines).toContainText("$58.90");
  await expect(page.getByTestId("hold-note")).toContainText("$150.00");
  await expect(page.getByTestId("pickup-address")).toContainText("742 Evergreen Terrace");
  await expect(page.getByTestId("cancel-open")).toBeVisible();
  await expectNoA11yViolations(page);
});

test("booking detail hides the exact address until paid and offers payment", async ({ page, request }) => {
  const userId = await openAs(page, request, {});
  await request.post(`${MOCK}/__mock/dashboard`, {
    data: {
      userId,
      details: {
        [uid(2)]: detail(2, {
          status: "pending_payment",
          paymentStatus: "unpaid",
          nextAction: "continue_payment",
          expiresAt: "2099-01-01T12:00:00Z",
          pickup: { area: "Near Memorial Park", addressVisible: false, address: null },
        }),
      },
    },
  });
  await page.goto(`/bookings/${uid(2)}`);
  await expect(page.getByTestId("address-hidden")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("Evergreen");
  await expect(page.getByRole("button", { name: "Continue to payment" })).toBeVisible();
  await expect(page.getByTestId("cancel-help")).toHaveCount(0);
  await expect(page.getByTestId("cancel-open")).toHaveCount(0);
  // A booking that isn't the caller's is "not found" (streamed, so the status line is already 200).
  await page.goto(`/bookings/${uid(99)}`);
  await expect(page.getByRole("heading", { name: "We couldn't find that page" })).toBeVisible();
});

test("activity pages use tabs instead of the mode switch", async ({ page, request }) => {
  await openAs(page, request, { badges: { renting: 3, owning: 2 } });
  await expect(page.getByRole("navigation", { name: "Account mode" })).toHaveCount(0);
  for (const path of ["/activity", "/owner/listings"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { name: /activity/i, level: 1 })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Account mode" })).toHaveCount(0);
  }
});
