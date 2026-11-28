import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, resetMock, seedUser, signInWithEmailCode, solidPng, waitForHeader } from "./helpers";

// Damage claims (Phase 9c) against the mock Supabase. The mock stands in for the SECURITY
// DEFINER functions; caps, windows, the waiver split and settlement are covered by
// supabase/tests/damage-claims.test.ts and damage-waiver.test.ts.

const EMAIL = "owner@example.com";
const LISTING = "5eed0000-0000-4000-8000-000000000001";
const BOOKING = "80000000-0000-4000-8000-000000000002";
const iso = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const detail = {
  id: BOOKING,
  listingId: LISTING,
  listingTitle: "Party tent",
  photoPath: null,
  ownerName: "Olivia O.",
  status: "owner_review",
  paymentStatus: "paid",
  expiresAt: null,
  confirmedAt: "2099-01-01T00:00:00Z",
  startDate: "2099-03-10",
  endDate: "2099-03-12",
  quantity: 1,
  handoff: "pickup",
  windows: [],
  isAuction: false,
  nextAction: "none",
  needsWindows: false,
  breakdown: {
    rentalCents: 5000,
    discountCents: 0,
    serviceFeeCents: 500,
    deliveryCents: 0,
    installationCents: 0,
    protectionCents: 500,
    taxCents: 390,
    totalCents: 6390,
  },
  holdCents: 5000,
  extras: { protection: true, installation: false, deliveryType: null },
  pickup: { area: "Near Memorial Park", addressVisible: false, address: null },
  deliveryAddress: null,
};

const limits = (protectedBooking: boolean) => ({
  minCents: 100,
  maxCents: protectedBooking ? 20000 : 30000,
  autoMaxCents: 15000,
  itemValueCents: 30000,
  protected: protectedBooking,
  deductibleCents: protectedBooking ? 5000 : null,
  coverageCents: protectedBooking ? 15000 : null,
  responseHours: 48,
});

const review = (role: "owner" | "renter", over: Record<string, unknown> = {}) => ({
  bookingId: BOOKING,
  status: "owner_review",
  role,
  timezone: "UTC",
  needsWindows: false,
  noShowParty: null,
  reviewEndsAt: iso(60 * 20),
  damageReportedAt: null,
  conditionFlagEndsAt: null,
  hold: { status: "authorized", amountCents: 5000, actionDeadline: null, renewalFailedAt: null },
  actions: role === "owner" ? ["complete_review", "report_damage", "return_review"] : [],
  legs: [],
  damageClaim: null,
  claimLimits: role === "owner" ? limits(false) : null,
  charges: [],
  ...over,
});

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

async function open(page: Page, request: APIRequestContext, state: unknown) {
  const { id: userId } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId, details: { [BOOKING]: detail } } });
  await request.post(`${MOCK}/__mock/handoff`, { data: { bookingId: BOOKING, state } });
  await signInWithEmailCode(page, request, EMAIL, `/bookings/${BOOKING}`);
  await waitForHeader(page);
}

test("owner files a claim; the renter disputes it and it goes to review", async ({ page, request }) => {
  await open(page, request, review("owner"));
  const panel = page.getByTestId("handoff-panel");
  await panel.getByRole("button", { name: "File a damage claim" }).click();
  const dialog = page.getByRole("dialog", { name: "File a damage claim" });
  await expect(dialog).toContainText("is a ceiling, not an automatic amount");
  await dialog.getByLabel("Amount to claim").fill("400");
  await dialog.getByRole("button", { name: "File damage claim" }).click();
  await expect(dialog).toContainText("You can claim up to $300.00");
  await dialog.getByLabel("Amount to claim").fill("60");
  await dialog.getByLabel("What's damaged?").fill("Torn canvas on the left side");
  await dialog.locator('input[type="file"]').setInputFiles({ name: "tear.png", mimeType: "image/png", buffer: solidPng(800, 600) });
  await expect(dialog.getByAltText("Photo 1")).toBeVisible();
  await dialog.getByRole("button", { name: "File damage claim" }).click();
  await expect(dialog).toHaveCount(0);
  const claim = page.getByTestId("damage-claim");
  await expect(claim).toContainText("Waiting for the renter");
  await expect(claim.getByTestId("claim-amount")).toHaveText("$60.00");
  await expectNoA11yViolations(page);

  // The renter's view of the same claim.
  await request.post(`${MOCK}/__mock/handoff/patch`, {
    data: {
      bookingId: BOOKING,
      patch: { role: "renter", actions: [], damageClaim: { ...(await claimOf(request)), actions: ["respond"] } },
    },
  });
  await page.reload();
  await expect(claim.getByTestId("claim-renter-part")).toHaveText("up to $60.00");
  await claim.getByRole("button", { name: "Dispute" }).click();
  await expect(claim).toContainText("Being reviewed by our team");
});

test("protected renter sees the deductible and accepts", async ({ page, request }) => {
  await open(
    page,
    request,
    review("renter", {
      damageReportedAt: iso(-30),
      damageClaim: {
        id: "dc_1",
        status: "open",
        amountCents: 8000,
        maxCents: 20000,
        itemValueCents: 30000,
        protected: true,
        deductibleCents: 5000,
        renterCents: 5000,
        waiverCents: 3000,
        payableCents: null,
        needsEvidence: false,
        lossKind: null,
        description: "Bent pole",
        respondBy: iso(60 * 40),
        respondedAt: null,
        renterResponse: null,
        renterNote: null,
        settledAt: null,
        photos: [],
        evidence: [],
        actions: ["respond"],
      },
    }),
  );
  const claim = page.getByTestId("damage-claim");
  await expect(claim.getByTestId("claim-renter-part")).toHaveText("up to $50.00 (damage protection deductible)");
  await expect(claim).toContainText("Covered by protection");
  await expect(claim).toContainText("Respond within");
  await expectNoA11yViolations(page);
  await claim.getByRole("button", { name: "Accept" }).click();
  await expect(claim).toContainText("Accepted");
  await expect(claim.getByTestId("claim-renter-part")).toHaveText("$50.00 (damage protection deductible)");
});

async function claimOf(request: APIRequestContext) {
  const res = await request.post(`${MOCK}/__mock/handoff/patch`, { data: { bookingId: BOOKING, patch: {} } });
  return ((await res.json()) as { damageClaim: Record<string, unknown> }).damageClaim;
}
