import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, clickReady, expectAfterRefresh, resetMock, seedUser, signInWithEmailCode, solidPng, waitForHeader } from "./helpers";

// Owner wizard (Phase 6c) against the mock Supabase: its owner stand-ins (e2e/mock-supabase) mirror
// the 6a RPC outcomes; the real rules are covered by supabase/tests/listing-wizard.test.ts.
// The AI draft is mocked by the same server (OpenRouter chat completions, POST /__mock/ai picks the answer).
// Rules v2 (docs/listing-rules.md): 6 steps, weekly/monthly discounts, listing window, handoff presets,
// round-trip delivery fee, publish without payouts, live screen, bidding after publish.
// Not covered here: Stripe Connect onboarding (unit-tested) and the auction gap error.

type Seed = {
  status?: "draft" | "published" | "paused" | "closed";
  /** false: an empty draft (no steps saved yet). Default: every step saved. */
  complete?: boolean;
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
  // Internal value rules stay hidden until they apply.
  await expect(page.getByText("This listing needs review")).toHaveCount(0);
  await expect(page.getByText(/$1,000|$5,000|review range/)).toHaveCount(0);
  await page.getByRole("button", { name: "Publish listing" }).click();
  await expect(page).toHaveURL(/\/live/);
  await expect(page.getByRole("heading", { name: "Thanks! We're taking a quick look" })).toBeVisible();
  await expect(page.getByText("In review", { exact: true })).toBeVisible();
  await expect(page.getByText(/email within 1 business day/)).toBeVisible();
});

test("$6,000 item is refused on the item step, without showing the tiers", async ({ page, request }) => {
  await openAs(page, request, { payouts: true }, "basics");
  await expect(page.getByText(/$1,000|$5,000|and up/)).toHaveCount(0);
  await page.getByLabel("What's it worth today?").fill("6000");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("This item's value is above what we can list right now.").first()).toBeVisible();
  await expect(page).toHaveURL(/step=basics/, { timeout: 15_000 });
});

test("publishing works without payouts; the live screen offers payout setup", async ({ page, request }) => {
  await openAs(page, request, { payouts: false }, "review");
  await expect(page.getByText(/Your earnings wait safely/)).toBeVisible();
  await expect(page.getByText("Set up payouts to publish")).toHaveCount(0);
  await expectNoA11yViolations(page);
  await page.getByRole("button", { name: "Publish listing" }).click();
  await expect(page).toHaveURL(/\/live/);
  await expect(page.getByRole("heading", { name: "Your listing is live" })).toBeVisible();
  await expect(page.getByText("Live", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What's next" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up payouts" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open dates for bids" })).toBeVisible();
  await expect(page.getByRole("link", { name: "View your listing" })).toBeVisible();
  await expect(page.getByRole("link", { name: "List another item" })).toBeVisible();
  // The one-time ?new=1 is dropped so a reload doesn't replay the confetti.
  await expect(page).toHaveURL(/\/live$/);
  await expectNoA11yViolations(page);
});

test("the live screen hides payout setup once payouts are ready", async ({ page, request }) => {
  const { id: ownerId } = await seedUser(request, { email: EMAIL, onboarded: true });
  const res = await request.post(`${MOCK}/__mock/owner-listing`, {
    data: { ownerId, status: "published", payouts: true },
  });
  const { id } = (await res.json()) as { id: string };
  await signInWithEmailCode(page, request, EMAIL, `/owner/listings/${id}/live`);
  await expect(page.getByRole("heading", { name: "Your listing is live" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up payouts" })).toHaveCount(0);
});

test("edit locks are shown on a listing with upcoming bookings", async ({ page, request }) => {
  await openAs(page, request, { status: "published", upcoming: 2, payouts: true }, "basics");
  await expect(
    page.getByRole("status").filter({ hasText: "This listing has upcoming bookings" }),
  ).toBeVisible();
  await expect(page.getByText(/Locked so existing bookings stay valid: .*item value/)).toBeVisible();
  await expect(page.getByLabel("What's it worth today?")).toBeDisabled();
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
  await expect(page.getByRole("heading", { name: "Check and publish" })).toBeVisible();
  await expect(page.getByText("Step 6 of 6: Review")).toBeVisible();
  await expect(page.getByRole("definition").filter({ hasText: "Cordless drill" })).toBeVisible();
});

test("availability: window, notice, days and an accessible calendar", async ({ page, request }) => {
  await openAs(page, request, { payouts: true }, "availability");
  await expect(page.getByText("Step 4 of 6: Availability")).toBeVisible();
  // Defaults let the owner continue: right away, 30 days, any day, same-day notice.
  await expect(page.getByRole("button", { name: "Right away" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "30 days" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Same day" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(/Renters can book up to 2 hours before pickup/)).toBeVisible();
  // A short window explains which discounts won't apply.
  await page.getByRole("button", { name: "1 week" }).click();
  await expect(page.getByText(/Your 30-day discount won't apply/)).toBeVisible();
  await page.getByRole("button", { name: "On a later date" }).click();
  await expect(page.getByLabel("First day renters can pick up")).toBeVisible();
  // Continue stays pressable (aria-disabled) while something is missing, so the inline reason can show;
  // Playwright treats aria-disabled as not enabled, hence force.
  await page.getByRole("button", { name: "Continue" }).click({ force: true });
  await expect(page.getByText("Choose a start date.")).toBeVisible();
  await page.getByRole("button", { name: "Right away" }).click();

  const day = page.getByRole("button", { name: /, open$/ }).last();
  await expect(day).toHaveAttribute("aria-pressed", "false");
  await day.click();
  await expect(page.getByText(/1 day blocked/)).toBeVisible();
  await expectNoA11yViolations(page);
});

const setAi = (request: APIRequestContext, mode: "ok" | "fail" | "invalid" | "limit") =>
  request.post(`${MOCK}/__mock/ai`, { data: { mode } });
const aiCalls = async (request: APIRequestContext) =>
  ((await (await request.get(`${MOCK}/__mock/ai`)).json()) as { calls: number }).calls;
const photo = (name: string) => ({ name, mimeType: "image/png", buffer: solidPng(800, 600) });

test("photos come first and the AI drafts the title and description", async ({ page, request }) => {
  await openAs(page, request, { complete: false, payouts: true, title: "" }, "photos");
  await expect(page.getByRole("heading", { name: "Start with photos" })).toBeVisible();
  await expect(page.getByLabel("Title", { exact: true })).toHaveCount(0);
  await page.locator("#photo-input").setInputFiles(photo("drill.png"));
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Cordless drill with case");
  await expect(page.getByLabel(/^Description/)).toHaveValue(/cordless drill shown with its battery/);
  await expect(page.getByText("Written from your photos. Change anything that isn't right.")).toBeVisible();
  expect(await aiCalls(request)).toBe(1);
  await expectNoA11yViolations(page);

  // The owner edits the text; "Write another draft" asks again and replaces it.
  await page.getByLabel("Title", { exact: true }).fill("My own title");
  await page.getByRole("button", { name: "Write another draft" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Cordless drill with case");
  expect(await aiCalls(request)).toBe(2);

  // The text carries to the item step, with the suggested category.
  await page.getByLabel("Title", { exact: true }).fill("Cordless drill, edited");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/step=basics/, { timeout: 15_000 });
  const preview = page.getByRole("complementary", { name: "Listing preview" });
  await expect(preview.getByRole("heading", { name: "Cordless drill, edited" })).toBeVisible();
});

test("when the AI fails the owner types the text and is never blocked", async ({ page, request }) => {
  await setAi(request, "fail");
  await openAs(page, request, { complete: false, payouts: true, title: "" }, "photos");
  await page.locator("#photo-input").setInputFiles(photo("drill.png"));
  await expect(page.getByText(/couldn't draft this automatically/)).toBeVisible();
  await expect(page.getByText("Written from your photos. Change anything that isn't right.")).toHaveCount(0);
  await page.getByLabel("Title", { exact: true }).fill("Typed by me");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page).toHaveURL(/step=basics/, { timeout: 15_000 });
  await expect(page.getByRole("complementary", { name: "Listing preview" }).getByRole("heading", { name: "Typed by me" })).toBeVisible();
});

test("an unusable AI reply and the daily limit fall back to manual entry", async ({ page, request }) => {
  await setAi(request, "invalid");
  await openAs(page, request, { complete: false, payouts: true, title: "" }, "photos");
  await page.locator("#photo-input").setInputFiles(photo("drill.png"));
  await expect(page.getByText(/couldn't draft this automatically/)).toBeVisible();
  await setAi(request, "limit");
  await page.getByRole("button", { name: "Write a draft" }).click();
  await expect(page.getByText(/used all your AI drafts for today/)).toBeVisible();
  await expect(page.getByLabel("Title", { exact: true })).toBeEditable();
});

test("a new listing goes through all 6 steps and lands on the live screen", async ({ page, request }) => {
  await openAs(page, request, { complete: false, title: "", payouts: false }, "photos");
  await expect(page.getByText("Step 1 of 6: Photos")).toBeVisible();
  await page.locator("#photo-input").setInputFiles(photo("drill.png"));
  await expect(page.getByLabel("Title", { exact: true })).toHaveValue("Cordless drill with case");
  await page.getByRole("button", { name: "Continue" }).click();

  // Details: category and value (never shown to renters).
  await expect(page.getByText("Step 2 of 6: Details")).toBeVisible();
  await page.getByRole("group", { name: "Category" }).getByRole("button", { name: "Tools" }).click();
  await page.getByLabel("What's it worth today?").fill("100");
  await page.getByRole("button", { name: "Continue" }).click();

  // Price: a suggested price, weekly and monthly discounts, what a renter pays.
  await expect(page.getByText("Step 3 of 6: Price")).toBeVisible();
  await expect(page.getByText(/Items like yours usually rent for about/)).toBeVisible();
  await page.getByLabel("Price per day").fill("25");
  await expect(page.getByLabel(/A week or longer/)).toHaveValue("10");
  await expect(page.getByLabel(/A full month/)).toHaveValue("25");
  await expect(page.getByRole("table", { name: "What a renter pays" })).toContainText("$25");
  await page.getByRole("button", { name: "Continue" }).click();

  // Availability: defaults are enough to continue.
  await expect(page.getByText("Step 4 of 6: Availability")).toBeVisible();
  await expect(page.getByText(/When it closes, you can reopen it with one tap/)).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  // Handoff: address, time-of-day presets, one round-trip delivery fee.
  await expect(page.getByText("Step 5 of 6: Handoff")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click({ force: true });
  await expect(page.getByText("Choose your pickup address").filter({ visible: true }).first()).toBeVisible();
  await page.getByLabel("Street address").fill("100 Main St");
  await page.getByLabel("City").fill("Omaha");
  await page.getByLabel("State").fill("NE");
  await page.getByLabel("Pickup ZIP code").fill("68132");
  await page.getByLabel("Neighborhood").fill("Dundee");
  await page.getByLabel("Pickup area").fill("Near Memorial Park");
  await expect(page.getByRole("button", { name: "Mornings" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("list", { name: "Pickup windows" }).getByRole("listitem").first()).toBeVisible();
  await page.getByRole("switch", { name: "Offer delivery" }).click();
  await page.getByLabel("Delivery fee for both trips").fill("15");
  await expect(page.getByRole("list", { name: "Delivery windows" }).getByRole("listitem").first()).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole("button", { name: "Continue" }).click();

  // Review lists every step, then Publish works without payouts.
  await expect(page.getByText("Step 6 of 6: Review")).toBeVisible();
  await expect(page.locator("dl").getByText("Cordless drill with case")).toBeVisible();
  await expect(page.getByText(/\$15 for both trips/)).toBeVisible();
  await expect(page.getByText(/10% off 7\+ days, 25% off 30 days/)).toBeVisible();
  await page.getByRole("button", { name: "Publish listing" }).click();
  await expect(page.getByRole("heading", { name: "Your listing is live" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Set up payouts" })).toBeVisible();
});

test("monthly discount below weekly is explained before saving", async ({ page, request }) => {
  await openAs(page, request, { payouts: true }, "pricing");
  await page.getByLabel(/A week or longer/).fill("30");
  await page.getByLabel(/A full month/).fill("10");
  await expect(page.getByText("Make the monthly discount at least the weekly one.").last()).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click({ force: true });
  await expect(page.getByRole("alert").filter({ hasText: "monthly discount" })).toBeVisible();
  await expect(page).toHaveURL(/step=pricing/);
});

test("bidding is opened from the live screen, never in the wizard", async ({ page, request }) => {
  const id = await openAs(page, request, { status: "published", payouts: true }, "basics");
  await expect(page.getByRole("button", { name: "Bidding" })).toHaveCount(0);
  await page.goto(`/owner/listings/${id}/live`);
  await page.getByRole("link", { name: "Open dates for bids" }).click();
  await expect(page.getByRole("heading", { name: "Open dates for bids" })).toBeVisible();
  await expect(page.getByText("Lowest bid you'll accept")).toBeVisible();
  await expect(page.getByText(/lowest allowed/)).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByRole("group", { name: "Quick picks" }).getByRole("button").first().click();
  await expect(page.getByRole("list", { name: "Bidding facts" }).or(page.getByLabel("Bidding facts"))).toBeVisible();
  await page.getByRole("button", { name: "Open for bids" }).click();
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByText(/^Open for bids: /)).toBeVisible();
  await expect(page.getByText(/Bids start at \$17\.50\/day/)).toBeVisible();
  // An open auction is read-only: the screen shows it and offers no change.
  await page.goto(`/owner/listings/${id}/bidding`);
  await expect(page.getByText("Bidding is open")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open for bids" })).toBeDisabled();
});

test("bidding can't be opened on a listing that isn't live", async ({ page, request }) => {
  const id = await openAs(page, request, { status: "paused", payouts: true }, "basics");
  await page.goto(`/owner/listings/${id}/bidding`);
  await expect(page).toHaveURL(/\/live$/);
  await expect(page.getByRole("button", { name: "Open dates for bids" })).toBeDisabled();
});
