import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, gotoHydrated, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Phase 14v B1: data for the redesigned owner and help screens, served by the mock. The amounts and
// scoping are covered by supabase/tests/owner-parity-data.test.ts.

const EMAIL = "owner@example.com";
const BOOKING = "70000000-0000-4000-8000-000000000001";
const LISTING = "5eed0000-0000-4000-8000-000000000001";
const month = (offset: number) => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + offset);
  return d.toISOString().slice(0, 7);
};
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("owner booking shows real progress times and the booking's earnings", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/cancel`, {
    data: {
      bookingId: BOOKING,
      quote: null,
      ownerRow: {
        id: BOOKING, public_code: "BK-7K4Q2M", terms_version: null, listing_id: LISTING, status: "owner_review",
        start_date: "2099-03-10", end_date: "2099-03-12", quantity: 1, listings: { title: "Folding tables" },
        created_at: "2099-03-01T15:00:00Z", confirmed_at: "2099-03-01T15:05:00Z", completed_at: null,
        booking_legs: [
          { leg: "pickup", window_start: "2099-03-10T15:00:00Z", window_end: "2099-03-10T17:00:00Z", completed_at: "2099-03-10T15:20:00Z" },
          { leg: "return", window_start: "2099-03-12T15:00:00Z", window_end: "2099-03-12T17:00:00Z", completed_at: null },
        ],
      },
    },
  });
  await request.post(`${MOCK}/__mock/owner-data`, {
    data: {
      userId: id,
      bookingEarnings: {
        [BOOKING]: {
          bookingId: BOOKING, rentalCents: 4500, deliveryCents: 1500, installationCents: 0, grossCents: 6000,
          refundsCents: 500, extensionCents: 0, lateFeeCents: 0, damageCents: 0, waiverCents: 0, stripeFeesCents: 0,
          deductionsCents: 0, reversedCents: 0, netCents: 5500, status: "pending", eligibleAt: null, transferredAt: null,
        },
      },
    },
  });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
  await waitForHeader(page);

  const progress = page.getByRole("region", { name: "Progress" });
  await expect(progress).toContainText("Booking received");
  await expect(progress).not.toContainText("Scheduled Mar 10");
  await expect(progress.getByRole("listitem").nth(3)).toContainText("Scheduled");
  const earnings = page.getByTestId("booking-earnings");
  await expect(earnings).toContainText("Delivery");
  await expect(earnings).toContainText("−$5.00");
  await expect(page.getByTestId("booking-earnings-net")).toHaveText("$55.00");
  await expect(earnings).toContainText("Paid out after the return check.");
  await expectNoA11yViolations(page);
});

test("owner listing cards and the listing calendar show bookings, requests and blocked dates", async ({ page, request }) => {
  const { id: ownerId } = await seedUser(request, { email: EMAIL, onboarded: true });
  const res = await request.post(`${MOCK}/__mock/owner-listing`, { data: { ownerId, title: "Cordless drill", status: "published" } });
  const { id: listingId } = (await res.json()) as { id: string };
  const next = month(1);
  await request.post(`${MOCK}/__mock/owner-data`, {
    data: {
      userId: ownerId,
      metrics: [{ listingId, dailyRateCents: 1500, upcomingCount: 2, paidOutCents: 12000 }],
      calendars: {
        [listingId]: {
          bookings: [
            { bookingId: BOOKING, startDate: `${next}-10`, endDate: `${next}-12`, status: "confirmed", renterFirstName: "Rita", quantity: 1 },
          ],
          requests: [{ bookingId: BOOKING, startDate: `${next}-13`, endDate: `${next}-14` }],
          blocked: [{ startsOn: `${next}-20`, endsOn: `${next}-21` }],
        },
      },
    },
  });
  await signInWithEmailCode(page, request, EMAIL, "/owner/listings");
  await waitForHeader(page);
  const card = page.getByRole("article", { name: "Cordless drill" });
  await expect(card.getByTestId("owner-listing-metrics")).toContainText("$15.00/day");
  await expect(card.getByTestId("owner-listing-metrics")).toContainText("2 upcoming bookings");
  await expect(card.getByTestId("owner-listing-metrics")).toContainText("$120.00 paid out");

  await gotoHydrated(page, `/owner/listings/${listingId}`);
  const bookings = page.getByRole("region", { name: "Upcoming bookings" });
  await expect(bookings.getByRole("link", { name: /Rita/ })).toHaveAttribute("href", `/bookings/${BOOKING}`);
  // A click during hydration can be dropped; retry until the month changes.
  await expect(async () => {
    if (!page.url().includes(`month=${next}`)) await page.getByRole("link", { name: "Next month" }).click({ timeout: 3_000 });
    await expect(page).toHaveURL(new RegExp(`month=${next}`), { timeout: 3_000 });
  }).toPass({ timeout: 20_000 });
  const calendar = page.getByRole("region", { name: new RegExp(next.slice(0, 4)) }).first();
  await expect(calendar.getByLabel(`${next}-11, booked`)).toBeVisible();
  await expect(calendar.getByLabel(`${next}-13, extension requested`)).toBeVisible();
  await expect(calendar.getByLabel(`${next}-20, blocked`)).toBeVisible();
  await expect(page.getByRole("list", { name: "Calendar key" })).toContainText("Extension requested");
  await expectNoA11yViolations(page);
});

test("earnings shows the last six months and totals by item", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/earnings`, {
    data: {
      userId: id,
      summary: {
        pendingCents: 0, scheduledCents: 0, nextEligibleAt: null, accruingCents: 0, onHoldCents: 0, paidCents: 17000,
        paidLast30Cents: 0, deductionsCents: 0, payoutsEnabled: true, cancelReview: false,
      },
    },
  });
  await request.post(`${MOCK}/__mock/owner-data`, {
    data: {
      userId: id,
      history: {
        timeZone: "UTC",
        months: [-5, -4, -3, -2, -1, 0].map((o, i) => ({ month: month(o), paidOutCents: i * 1000 })),
        items: [
          { listingId: LISTING, title: "Cordless drill", paidOutCents: 12000, bookings: 3 },
          { listingId: "5eed0000-0000-4000-8000-000000000002", title: "Camping tent", paidOutCents: 5000, bookings: 1 },
        ],
      },
    },
  });
  await signInWithEmailCode(page, request, EMAIL, "/owner/earnings");
  await waitForHeader(page);
  const chart = page.getByTestId("earnings-chart");
  await expect(chart.getByRole("listitem")).toHaveCount(6);
  await expect(chart.getByRole("listitem").last()).toContainText("$50.00");
  const byItem = page.getByTestId("earnings-by-item");
  await expect(byItem).toContainText("Cordless drill");
  await expect(byItem).toContainText("3 rentals");
  await expect(byItem).toContainText("$120.00");
  await expectNoA11yViolations(page);
});

test("claims list and the Help requests list", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/owner-data`, {
    data: {
      userId: id,
      claims: [
        {
          id: "c1aa0000-0000-4000-8000-000000000001", booking_id: BOOKING, owner_id: id, amount_cents: 6000,
          status: "open", respond_by: `${day(2)}T12:00:00Z`, created_at: `${day(-1)}T12:00:00Z`,
          bookings: { public_code: "BK-7K4Q2M", listings: { title: "Folding tables" } },
        },
      ],
    },
  });
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: [
        {
          id: "7c1a0000-0000-4000-8000-000000000001", publicCode: "SP-7K4Q2M", topic: "Where is my pickup address?",
          kind: "contact", status: "waiting", message: "I cannot see the pickup address.", createdAt: `${day(-2)}T12:00:00Z`,
          customerId: id, subject: "Where is my pickup address?", priority: "normal", tags: [],
        },
      ],
      disputes: [],
      approvals: [],
    },
  });
  await signInWithEmailCode(page, request, EMAIL, "/activity");
  await waitForHeader(page);
  await page.getByRole("link", { name: /Claims and disputes/ }).click();
  await expect(page).toHaveURL(/\/activity\/claims$/);
  const claim = page.getByTestId("claims-list").getByRole("link");
  await expect(claim).toContainText("Damage claim · Folding tables");
  await expect(claim).toContainText("Waiting for response");
  await expect(claim).toContainText("$60.00");
  await expect(claim).toHaveAttribute("href", `/bookings/${BOOKING}`);
  await expectNoA11yViolations(page);

  await gotoHydrated(page, "/help");
  const requests = page.getByTestId("your-requests");
  await expect(requests).toContainText("Where is my pickup address?");
  await expect(requests).toContainText("SP-7K4Q2M");
  await expect(requests).toContainText("Waiting on you");
});

test("listing page shows the distance from the search area", async ({ page }) => {
  await gotoHydrated(page, `/listings/${LISTING}`);
  await expect(page.getByTestId("listing-distance")).toHaveText(/· (Under 1 mi|\d+(\.\d)? mi) from /);
});
