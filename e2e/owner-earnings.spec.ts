import { expect, test } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickUntilUrl, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Owner earnings (Phase 9b) against the mock Supabase, which serves the seeded server buckets.
// The real bucketing and netting are covered by supabase/tests/earnings.test.ts.

const uid = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const row = (n: number, over: Record<string, unknown> = {}) => ({
  bookingId: uid(n),
  title: `Cordless drill ${n}`,
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  renterFirstName: "Rita",
  grossCents: 5000,
  refundsCents: 0,
  lateFeeCents: 0,
  damageCents: 0,
  waiverCents: 0,
  stripeFeesCents: 0,
  deductionsCents: 0,
  reversedCents: 0,
  netCents: 5000,
  status: "scheduled",
  bookingStatus: "completed",
  eligibleAt: "2099-03-15T10:00:00Z",
  transferredAt: null,
  ...over,
});
const summary = {
  pendingCents: 2500, scheduledCents: 9000, nextEligibleAt: "2099-03-15T10:00:00Z", accruingCents: 0,
  onHoldCents: 0, paidCents: 12000, paidLast30Cents: 4000, deductionsCents: 201, payoutsEnabled: false,
  cancelReview: true,
};

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("tiles, banners, per-booking breakdown, deductions and paging", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: "owner@example.com", onboarded: true });
  const scheduled = Array.from({ length: 11 }, (_, i) => row(i + 1));
  scheduled[0] = row(1, { refundsCents: 1000, stripeFeesCents: 0, netCents: 4000 });
  await request.post(`${MOCK}/__mock/earnings`, {
    data: {
      userId: id,
      summary,
      pages: { scheduled: { rows: scheduled } },
      deductions: [
        { id: uid(90), kind: "cancellation_fee", bookingId: uid(91), amountCents: 201, remainingCents: 201, note: null, createdAt: "2099-02-01T10:00:00Z" },
      ],
    },
  });
  await signInWithEmailCode(page, request, "owner@example.com", "/owner/earnings?tab=scheduled");
  await waitForHeader(page);

  await expect(page.getByRole("heading", { name: "Earnings" })).toBeVisible();
  await expect(page.getByTestId("earnings-Upcoming")).toHaveText("$25.00");
  await expect(page.getByTestId("earnings-Scheduled")).toHaveText("$90.00");
  await expect(page.getByTestId("earnings-Paid out")).toHaveText("$120.00");
  await expect(page.getByText("Your listings are paused for review")).toBeVisible();
  await expect(page.getByText("Payouts aren't enabled yet")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Stripe dashboard" })).toHaveCount(0);
  await expect(page.getByTestId("earnings-deductions")).toContainText("Cancellation fee");

  const rows = page.getByTestId("earnings-row");
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText("Refunded to renter");
  await expect(rows.first().getByTestId("earnings-net")).toHaveText("$40.00");

  await clickUntilUrl(page, page.getByRole("link", { name: /Next/ }), /tab=scheduled&page=2/);
  await expect(page).toHaveURL(/tab=scheduled&page=2/);
  await expect(page.getByTestId("earnings-row")).toHaveCount(1);
  // Last: running axe before the click made the client navigation lose the click (see api-gaps).
  await expectNoA11yViolations(page);
});

test("empty tab", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: "owner@example.com", onboarded: true });
  await request.post(`${MOCK}/__mock/earnings`, {
    data: { userId: id, summary: { ...summary, cancelReview: false, payoutsEnabled: true } },
  });
  await signInWithEmailCode(page, request, "owner@example.com", "/owner/earnings?tab=paid");
  await waitForHeader(page);
  await expect(page.getByText("Nothing paid out")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open Stripe dashboard" })).toBeVisible();
});

test("earnings uses activity tabs without a mode switch", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: "owner@example.com", onboarded: true });
  await request.post(`${MOCK}/__mock/earnings`, { data: { userId: id, summary } });
  await signInWithEmailCode(page, request, "owner@example.com", "/owner/earnings");
  await expect(page.getByRole("heading", { name: "Earnings" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Account mode" })).toHaveCount(0);
});

test("paid payouts use a table on desktop and cards on phones", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: "owner@example.com", onboarded: true });
  await request.post(`${MOCK}/__mock/earnings`, {
    data: { userId: id, summary, pages: { paid: { rows: [row(1, { status: "transferred", transferredAt: "2099-03-15T10:00:00Z" })] } } },
  });
  await signInWithEmailCode(page, request, "owner@example.com", "/owner/earnings?tab=paid");
  const table = page.getByRole("table");
  await expect(table).toBeVisible();
  await expect(table).toContainText("Cordless drill 1");
  await expect(table).toContainText("$50.00");
  await page.setViewportSize({ width: 375, height: 900 });
  await expect(table).toBeHidden();
  await expect(page.getByTestId("earnings-row").filter({ visible: true })).toContainText("Cordless drill 1");
});
