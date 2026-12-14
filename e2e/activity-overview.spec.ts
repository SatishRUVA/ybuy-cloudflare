import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { MOCK, resetMock, seedUser, signInWithEmailCode } from "./helpers";

const EMAIL = "activity@example.com";
const bookingId = "70000000-0000-4000-8000-000000000001";
const auctionId = "70000000-0000-4000-8000-000000000002";
const overview = {
  rentingNow: 1,
  lendingNow: 2,
  paidOutThisMonthCents: 8500,
  monthStart: "2026-12-01",
  timeZone: "America/Chicago",
  actions: [
    { kind: "pickup", bookingId, title: "Pick up Camera", detail: "Pickup today", dueAt: "2026-12-14T18:00:00Z" },
    { kind: "auction", auctionId, listingId: auctionId, title: "You won a kayak", detail: "Pay to confirm your booking", dueAt: "2026-12-14T20:00:00Z" },
  ],
  comingUp: [
    { bookingId, role: "renter", title: "Camera", photoPath: "/home/categories/photo-video.webp", status: "confirmed", startDate: "2026-12-14", endDate: "2026-12-16", amountCents: 12000 },
    { bookingId: auctionId, role: "owner", title: "Kayak", photoPath: "/home/categories/outdoors.webp", status: "in_progress", startDate: "2026-12-15", endDate: "2026-12-17", amountCents: 8500 },
  ],
};

test.beforeEach(async ({ request }) => { await resetMock(request); });

test("shows populated activity and captures signed-in prototype parity", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId: id, overview } });
  await signInWithEmailCode(page, request, EMAIL, "/activity");
  await expect(page.getByRole("link", { name: /Paid out in December/ })).toHaveAttribute("href", "/owner/earnings");
  await expect(page.getByRole("heading", { name: "Needs you (2)" })).toBeVisible();
  await expect(page.getByText("Pick up Camera")).toBeVisible();
  await expect(page.getByText("You won a kayak")).toBeVisible();
  await expect(page.getByRole("link", { name: "Pay", exact: true })).toHaveAttribute("href", `/listings/${auctionId}/bid`);
  await expect(page.getByText("Renting", { exact: true })).toBeVisible();
  await expect(page.getByText("Lending", { exact: true })).toBeVisible();
  await expect(page.getByText("$120.00")).toBeVisible();
  await expect(page.getByRole("link", { name: "Claims and disputes" })).toHaveAttribute("href", "/activity/bookings");
  await expect(page.getByText("Unavailable", { exact: false })).toHaveCount(0);

  mkdirSync(".logs/parity/v3b", { recursive: true });
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: `.logs/parity/v3b/app-${width}.png`, fullPage: true, animations: "disabled" });
    await page.goto("/ybuy-customer-prototype.html#activity");
    await page.evaluate("window.__ybuy.S.session = true; window.__ybuy.go('activity')");
    await expect(page.getByRole("heading", { name: /Needs you/ })).toBeVisible();
    await page.screenshot({ path: `.logs/parity/v3b/prototype-${width}.png`, fullPage: true, animations: "disabled" });
    await page.goto("/activity");
    await expect(page.getByRole("heading", { name: "Needs you (2)" })).toBeVisible();
  }
});

test("shows one retryable error and then the empty state", async ({ page, request }) => {
  const { id } = await seedUser(request, { email: EMAIL, onboarded: true });
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId: id, overview: { error: true } } });
  await signInWithEmailCode(page, request, EMAIL, "/activity");
  const error = page.getByRole("alert").filter({ hasText: "We couldn't load your activity." });
  await expect(error).toHaveCount(1);
  await request.post(`${MOCK}/__mock/dashboard`, { data: { userId: id } });
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("You're all caught up.")).toHaveCount(2);
  await expect(error).toHaveCount(0);
});
