import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickReady, expectAfterRefresh, resetMock, seedUser, signInWithEmailCode, waitForHeader } from "./helpers";

// Owner wizard (Phase 6c) against the mock Supabase: its owner stand-ins (e2e/mock-supabase) mirror
// the 6a RPC outcomes; the real rules are covered by supabase/tests/listing-wizard.test.ts.
// Not covered here: Stripe Connect onboarding (unit-tested), photo upload and the auction gap error.

type Seed = {
  status?: "draft" | "published" | "paused";
  valueCents?: number;
  upcoming?: number;
  openAuction?: boolean;
  payouts?: boolean;
  title?: string;
};

const EMAIL = "owner@example.com";

async function openAs(
  page: Page,
  request: APIRequestContext,
  seed: Seed,
  step: string,
): Promise<string> {
  const { id: ownerId } = await seedUser(request, { email: EMAIL, onboarded: true });
  const res = await request.post(`${MOCK}/__mock/owner-listing`, { data: { ownerId, ...seed } });
  const { id } = (await res.json()) as { id: string };
  await signInWithEmailCode(page, request, EMAIL, `/owner/listings/${id}/edit?step=${step}`);
  await expect(page.locator("#step-title")).toBeVisible();
  await waitForHeader(page);
  return id;
}

const ownerState = async (request: APIRequestContext) =>
  (await (await request.get(`${MOCK}/__mock/owner-state`)).json()) as {
    listings: { id: string; status: string }[];
    deleted: string[];
  };

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("$2,000 item goes to review instead of live", async ({ page, request }) => {
  await openAs(page, request, { valueCents: 200000, payouts: true }, "review");
  await expect(page.getByText("This listing needs review")).toBeVisible();
  await page.getByRole("button", { name: "Publish listing" }).click();
  await expect(page.getByRole("heading", { name: "Sent for review" })).toBeVisible();
});

test("$6,000 item is refused on the item step", async ({ page, request }) => {
  await openAs(page, request, { payouts: true }, "basics");
  await page.getByLabel("Estimated item value ($)").fill("6000");
  await page.getByRole("button", { name: "Save & continue" }).click();
  await expect(
    page.getByText("Items valued above the platform limit can't be listed.").first(),
  ).toBeVisible();
  await expect(page).toHaveURL(/step=basics/);
});

test("publish is blocked until payouts are set up", async ({ page, request }) => {
  await openAs(page, request, { payouts: false }, "review");
  await expect(page.getByText("Set up payouts to publish")).toBeVisible();
  await expect(page.getByRole("button", { name: "Publish listing" })).toBeDisabled();
  await expectNoA11yViolations(page);
});

test("edit locks are shown on a listing with upcoming bookings", async ({ page, request }) => {
  await openAs(page, request, { status: "published", upcoming: 2, payouts: true }, "basics");
  await expect(
    page.getByRole("status").filter({ hasText: "This listing has upcoming bookings" }),
  ).toBeVisible();
  await expect(page.getByText(/Locked so existing bookings stay valid: .*item value/)).toBeVisible();
  await expect(page.getByLabel("Estimated item value ($)")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Archive listing" })).toBeDisabled();
  await expect(
    page.getByText("You can't archive this listing while it has upcoming bookings."),
  ).toBeVisible();
  await expectNoA11yViolations(page);
});

test("a published listing can be paused and resumed", async ({ page, request }) => {
  const id = await openAs(page, request, { status: "published", payouts: true }, "basics");
  await clickReady(page.getByRole("button", { name: "Pause listing" }));
  await page.getByRole("button", { name: "Confirm pause listing" }).click();
  await expectAfterRefresh(page, () => expect(page.getByText("This listing is paused.")).toBeVisible({ timeout: 3_000 }));
  await page.getByRole("button", { name: "Resume listing" }).click();
  await page.getByRole("button", { name: "Confirm resume listing" }).click();
  await expectAfterRefresh(page, () => expect(page.getByRole("button", { name: "Pause listing" })).toBeVisible({ timeout: 3_000 }));
  expect((await ownerState(request)).listings.find((l) => l.id === id)?.status).toBe("published");
});

test("archive is refused with a reason while an auction is open", async ({ page, request }) => {
  await openAs(page, request, { status: "published", openAuction: true, payouts: true }, "basics");
  await expect(page.getByRole("button", { name: "Archive listing" })).toBeDisabled();
  await expect(page.getByText(/while an auction is open/)).toBeVisible();
});

test("archiving a quiet listing leaves the wizard", async ({ page, request }) => {
  const id = await openAs(page, request, { status: "published", payouts: true }, "basics");
  await page.getByRole("button", { name: "Archive listing" }).click();
  await page.getByRole("button", { name: "Confirm archive listing" }).click();
  await expect(page).toHaveURL(/\/owner$/);
  expect((await ownerState(request)).listings.find((l) => l.id === id)?.status).toBe("archived");
});

test("a draft can be deleted", async ({ page, request }) => {
  const id = await openAs(page, request, { status: "draft", payouts: true }, "basics");
  await expect(page.getByRole("button", { name: "Archive listing" })).toHaveCount(0);
  await page.getByRole("button", { name: "Delete draft" }).click();
  await page.getByRole("button", { name: "Confirm delete draft" }).click();
  await expect(page).toHaveURL(/\/owner$/);
  expect((await ownerState(request)).deleted).toContain(id);
});

test("a draft resumes at its saved step", async ({ page, request }) => {
  const { id: ownerId } = await seedUser(request, { email: EMAIL, onboarded: true });
  const res = await request.post(`${MOCK}/__mock/owner-listing`, {
    data: { ownerId, title: "Cordless drill", payouts: true },
  });
  const { id } = (await res.json()) as { id: string };
  await signInWithEmailCode(page, request, EMAIL, `/owner/listings/${id}/edit`);
  await expect(page.getByRole("heading", { name: "Review & publish" })).toBeVisible();
  await expect(page.getByText("Cordless drill")).toBeVisible();
});

test("availability uses an accessible month calendar", async ({ page, request }) => {
  await openAs(page, request, { payouts: true }, "availability");
  await expect(page.getByText("No blocked dates. Every day is open.")).toBeVisible();
  const month = page.getByRole("group", { name: /^Dates in / });
  const day = month.getByRole("button", { disabled: false }).last();
  await expect(day).toHaveAttribute("aria-pressed", "false");
  await day.click();
  await expect(day).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/^Blocked: /)).toBeVisible();
  await day.click();
  await expect(page.getByText("No blocked dates. Every day is open.")).toBeVisible();
  await expectNoA11yViolations(page);
});
