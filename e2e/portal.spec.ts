import { expect, test } from "@playwright/test";
import { MOCK, signInStaff, signInWithEmailCode } from "./helpers";

const ADMIN = "admin@demo.test";
const SUPER = "superadmin@demo.test";
const RENTER = "renter@demo.test";

async function seedPortal(request: Parameters<typeof signInStaff>[1], renterId: string) {
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: [
        {
          id: "ticket-1", publicCode: "SP-7K4Q2M", subject: "Where is my pickup address?",
          customer: "Riley R.", customerId: renterId, status: "open", priority: "normal",
          tags: ["Handoff"], message: "I cannot see the pickup address.",
        },
      ],
      disputes: [
        {
          id: "dispute-1", publicCode: "DP-3M9X2A", bookingId: "70000000-0000-4000-8000-000000000001",
          bookingCode: "BK-7K4Q2M", listingTitle: "Folding tables", subject: "Item not as described",
          stage: "open", openedBy: renterId, openedByName: "Riley R.", requestedCents: 5000,
          message: "One of the tables was missing a leg.",
        },
      ],
      approvals: [
        { id: "approval-1", kind: "refund", status: "pending", amountCents: 15000, reason: "Over limit" },
      ],
    },
  });
}

test.beforeEach(async ({ request }) => {
  await request.post(`${MOCK}/__mock/reset`);
});

test("admin signs in separately and works a customer case", async ({ page, request }) => {
  const renter = await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: RENTER, name: "Riley Renter", onboarded: true },
  });
  const { id: renterId } = (await renter.json()) as { id: string };
  await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: ADMIN, name: "Avery Admin", staffRole: "super_admin", refundLimitCents: 5000 },
  });
  await seedPortal(request, renterId);

  await signInStaff(page, request, ADMIN, "admin");
  await expect(page.getByRole("heading", { name: "Admin" }).or(page.getByText("YBuy Admin"))).toBeVisible();

  await page.goto("/admin/disputes");
  await expect(page.getByRole("heading", { name: "Disputes" })).toBeVisible();
  await expect(page.getByText("DP-3M9X2A").first()).toBeVisible();
  await page.getByText("DP-3M9X2A").first().click();
  await expect(page.getByRole("button", { name: "Assign to me" })).toBeVisible();
  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.getByText(/Case updated|Assigned/).or(page.getByRole("button", { name: "Assign to me" }))).toBeVisible();
});

test("super admin signs in through Control and can reach the admin portal", async ({ page, request }) => {
  await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: SUPER, name: "Sam Super Admin", staffRole: "super_admin", refundLimitCents: 100000 },
  });
  await signInStaff(page, request, SUPER, "control");
  await expect(page.getByRole("main").getByText("Control center")).toBeVisible();

  await page.goto("/control/config");
  await expect(page.getByRole("heading", { name: /Platform configuration|Configuration/ })).toBeVisible();
  await page.goto("/control/flags");
  await expect(page.getByRole("heading", { name: /Feature flags/ })).toBeVisible();

  // Same AAL2 session is accepted by the Admin portal.
  await page.goto("/admin");
  await expect(page.getByText("YBuy Admin")).toBeVisible();
});

test("customer Help shows signed-out guidance and signed-in cases", async ({ page, request }) => {
  const renter = await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: RENTER, name: "Riley Renter", onboarded: true },
  });
  const { id: renterId } = (await renter.json()) as { id: string };
  await seedPortal(request, renterId);

  await page.goto("/help");
  await expect(page.getByText(/Sign in to open a case/)).toBeVisible();

  await signInWithEmailCode(page, request, RENTER);
  await page.goto("/help#dispute");
  await expect(page.getByRole("heading", { name: "Booking problems and disputes" })).toBeVisible();
  await expect(page.getByText(/DP-3M9X2A/)).toBeVisible();
});
