import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickReady, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Paid cancellations (Phase 9b) against the mock Supabase. The mock serves the seeded server quote;
// the real tiers, fees and side effects are covered by supabase/tests/cancellation and owner-cancel.

const BOOKING = "70000000-0000-4000-8000-000000000001";
const LISTING = "5eed0000-0000-4000-8000-000000000001";
const policy = { fullRefundHours: 48, partialRefundHours: 24, partialRentalRefundBps: 5000, ownerCancelLimit: 3, ownerCancelWindowDays: 90 };
const parts = (rental: number, tax: number) => ({ rental, service_fee: 0, delivery: 0, installation: 0, protection: 0, tax });

const detail = {
  id: BOOKING,
  listingId: LISTING,
  listingTitle: "Folding tables",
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
  breakdown: {
    rentalCents: 5000, discountCents: 0, serviceFeeCents: 500, deliveryCents: 0,
    installationCents: 0, protectionCents: 0, taxCents: 390, totalCents: 5890,
  },
  holdCents: 1500,
  extras: { protection: false, installation: false, deliveryType: null },
  pickup: { area: "Near Memorial Park", addressVisible: true, address: null },
  deliveryAddress: null,
};

async function open(page: Page, request: APIRequestContext, email: string, seed: Record<string, unknown>) {
  const { id } = await seedUser(request, { email, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId: id, ...seed } });
  await signInWithEmailCode(page, request, email, `/bookings/${BOOKING}`);
  await waitForHeader(page);
  return id;
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("renter cancels in tier 2 and sees the server's partial refund", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/cancel`, {
    data: {
      bookingId: BOOKING,
      quote: {
        role: "renter", tier: "partial", pickupAt: "2099-03-10T09:00:00Z", hoursBefore: 30,
        nextTierAt: "2099-03-09T09:00:00Z", parts: parts(2500, 195), refundCents: 2695, policy,
      },
    },
  });
  await open(page, request, "renter@example.com", { details: { [BOOKING]: detail } });
  await clickReady(page.getByTestId("cancel-open"));
  const dialog = page.getByRole("dialog", { name: "Cancel this booking?" });
  await expect(dialog.getByTestId("cancel-tier")).toHaveText("Partial refund");
  await expect(dialog.getByTestId("cancel-refund")).toHaveText("$26.95");
  await expect(dialog.getByTestId("cancel-next-tier")).toContainText("The refund drops at");
  await expectNoA11yViolations(page);
  await dialog.getByTestId("cancel-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("cancel-open")).toHaveCount(0);
});

test("a tier that moved on is refused and the new amount is shown", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/cancel`, {
    data: {
      bookingId: BOOKING,
      quote: {
        role: "renter", tier: "partial", pickupAt: "2099-03-10T09:00:00Z", hoursBefore: 24.01,
        nextTierAt: "2099-03-09T09:00:00Z", parts: parts(2500, 195), refundCents: 2695, policy,
      },
      nextTier: { tier: "late", nextTierAt: null, parts: parts(0, 0), refundCents: 0 },
    },
  });
  await open(page, request, "renter@example.com", { details: { [BOOKING]: detail } });
  await clickReady(page.getByTestId("cancel-open"));
  const dialog = page.getByRole("dialog", { name: "Cancel this booking?" });
  await expect(dialog.getByTestId("cancel-tier")).toHaveText("Partial refund");
  await request.post(`${MOCK}/__mock/cancel/advance`, { data: { bookingId: BOOKING } });
  await dialog.getByTestId("cancel-confirm").click();
  await expect(dialog.getByText("The refund changed while you were deciding")).toBeVisible();
  await expect(dialog.getByTestId("cancel-tier")).toHaveText("Late cancellation");
  await expect(dialog.getByTestId("cancel-refund")).toHaveText("$0.00");
});

test("owner cancel shows the fee and cancellations left, and needs a reason", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/cancel`, {
    data: {
      bookingId: BOOKING,
      quote: {
        role: "owner", tier: "owner", pickupAt: "2099-03-10T09:00:00Z", hoursBefore: 30, nextTierAt: null,
        parts: { ...parts(5000, 390), service_fee: 500 }, refundCents: 5890, ownerFeeCents: 201,
        ownerFeePending: false, cancellationsLeft: 2, ownerCents: 5000, policy,
      },
      ownerRow: {
        id: BOOKING, public_code: null, terms_version: null, listing_id: LISTING, status: "confirmed", start_date: "2099-03-10", end_date: "2099-03-12",
        quantity: 2, listings: { title: "Folding tables" },
      },
    },
  });
  await open(page, request, "owner@example.com", {});
  await clickReady(page.getByTestId("cancel-open"));
  const dialog = page.getByRole("dialog", { name: "Cancel this booking?" });
  await expect(dialog.getByTestId("cancel-refund")).toHaveText("$58.90");
  await expect(dialog).toContainText("$2.01 cancellation fee, taken from your next payout");
  await expect(dialog).toContainText("2 more cancellations in 90 days pauses your listings.");
  await expect(dialog.getByTestId("cancel-confirm")).toBeDisabled();
  await dialog.getByLabel("Reason").fill("The tent pole snapped");
  await dialog.getByTestId("cancel-confirm").click();
  await expect(dialog).toHaveCount(0);
});
