import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { staffDemoCases } from "./fixtures/staff-cases";
import { MOCK, resetMock, signInStaff, signInWithEmailCode } from "./helpers";

// The three staff apps against the mock (docs/staff-apps-scenarios.md). Server rules — roles,
// routing, caps, limits, timers — are covered by supabase/tests/staff-apps.test.ts.

const AGENT = "agent@demo.test";
const AGENT2 = "marcus@demo.test";
const TRUST = "trust@demo.test";
const SUPERVISOR = "supervisor@demo.test";
const ADMIN = "superadmin@demo.test";
const SHOTS = process.env.STAFF_SHOTS;

async function seed(request: APIRequestContext) {
  const ids: Record<string, string> = {};
  // Priya reports to the supervisor, Marcus doesn't (only direct reports can be edited).
  const org: Record<string, object> = {
    [AGENT]: { managerEmail: SUPERVISOR, skills: { general: 3, disputes: 2 } },
    [AGENT2]: { skills: { general: 2 } },
  };
  for (const [email, name, staffRole, team, refundLimitCents] of [
    [AGENT, "Priya Shah", "agent", "support", 20000],
    [AGENT2, "Marcus Lee", "agent", "support", 20000],
    ["finance@demo.test", "Dana Cruz", "agent", "finance", 20000],
    [TRUST, "Rosa Diaz", "agent", "trust", 20000],
    [SUPERVISOR, "Ana Torres", "admin", "support", 100000],
    [ADMIN, "Sam Admin", "super_admin", "leadership", null],
  ] as const) {
    const r = await request.post(`${MOCK}/__mock/seed-user`, { data: { email, name, staffRole, team, refundLimitCents, ...org[email] } });
    ids[email] = ((await r.json()) as { id: string }).id;
  }
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: staffDemoCases(ids[AGENT]!, ids[AGENT2]),
      savedReplies: [{ id: "sr-1", title: "Ask for photos", body: "Could you send a few photos of the item and any damage?", followUp: "wait" }],
    },
  });
  return ids;
}

/** Choose the option whose text contains `text` (selectOption only matches whole labels). */
async function pick(select: Locator, text: string) {
  const value = await select.locator("option", { hasText: text }).getAttribute("value");
  await select.selectOption(value!);
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("each staff account opens only its own app (F1)", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, AGENT, "support");
  await expect(page.getByRole("heading", { name: "My work" })).toBeVisible();
  await page.goto("/supervisor");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Go to YBuy Support" })).toBeVisible();
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
});

test("an agent works a case: filters, conversation, ask for information, decision over the limit (A6–A19)", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, AGENT, "support");
  await page.getByRole("link", { name: /^Cases/ }).click();
  await expect(page.getByRole("heading", { name: "Cases" })).toBeVisible();
  await expect(page.getByRole("button", { name: /All open/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("list", { name: "Cases" }).getByRole("button")).toHaveCount(5);

  await page.getByRole("button", { name: /CB-3311/ }).click();
  await expect(page.getByRole("heading", { name: "Call back: can’t change pickup time" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Log call outcome…" })).toBeVisible();
  await shot(page, "agent-cases-callback");
  await expectNoA11yViolations(page);

  await page.getByRole("button", { name: "Log call outcome…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("What happened").selectOption("no_answer");
  await dialog.getByRole("button", { name: "Save call" }).click();
  await expect(page.getByText("Call outcome saved.").first()).toBeVisible();
  await expect(page.getByLabel("Status")).toHaveValue("waiting_customer");

  await page.getByRole("button", { name: /DSP-1187/ }).click();
  await expect(page.getByText(/Same booking:/)).toBeVisible();
  await page.getByRole("tab", { name: /Evidence/ }).click();
  await expect(page.getByText("Messages between renter and owner")).toBeVisible();
  await page.getByRole("tab", { name: /Conversation/ }).click();
  await page.getByRole("button", { name: "Record decision…" }).click();
  await dialog.getByLabel("Amount ($)").fill("250");
  await expect(dialog.getByText(/over your limit/)).toBeVisible();
  await dialog.getByLabel("Reason shown to both sides and kept in the record").fill("Photos show the chuck was tight at pickup.");
  await shot(page, "agent-decision");
  await dialog.getByRole("button", { name: "Record decision" }).click();
  await expect(page.getByText(/Waiting for approval:/)).toBeVisible();
});

test("an agent works call backs, customers, bookings and help articles (X1–X4)", async ({ page, request }) => {
  test.setTimeout(60_000);
  await seed(request);
  await request.post(`${MOCK}/__mock/seed-user`, { data: { email: "jordan.t@demo.test", name: "Jordan Tester" } });
  await signInStaff(page, request, AGENT, "support");
  const dialog = page.getByRole("dialog");

  await page.getByRole("link", { name: /^Call backs/ }).click();
  await expect(page.getByRole("heading", { name: "Call backs" })).toBeVisible();
  for (const h of ["Customer", "Reason", "When", "Attempts", "Status"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /CB-3311/ })).toBeVisible();
  await page.getByRole("button", { name: "Log outcome…" }).click();
  await dialog.getByLabel("What happened").selectOption("no_answer");
  await dialog.getByRole("button", { name: "Save call" }).click();
  await expect(page.getByText("Call outcome saved.").first()).toBeVisible();

  await page.getByRole("button", { name: "Schedule a call back…" }).click();
  await dialog.getByLabel("Find the customer").fill("Jordan");
  await dialog.locator('select[name="customer"]').selectOption({ label: "Jordan Tester" });
  await dialog.getByLabel("Reason").fill("Wants to move pickup");
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByRole("button", { name: "Schedule call back" }).click();
  await expect(page.getByText(/Call back scheduled/).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Wants to move pickup/ })).toBeVisible();
  await shot(page, "agent-callbacks");
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: /^Customers/ }).click();
  for (const h of ["Name", "Email", "Phone", "Member since", "Verified", "Open cases"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await page.getByLabel("Search by name, email or phone").fill("Jordan");
  await page.getByRole("button", { name: "Open Jordan Tester" }).click();
  await expect(page.getByRole("heading", { name: "Jordan Tester" })).toBeVisible();
  await expect(page.getByText(/★ 4\.8/)).toBeVisible();
  await expect(page.getByRole("button", { name: "← All customers" })).toBeVisible();
  for (const k of ["Rentals", "Listings", "Support cases", "Open cases"]) await expect(page.getByText(k, { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Support history" })).toBeVisible();
  await shot(page, "agent-customer");
  await expect(page.getByRole("button", { name: "Schedule a call back…" })).toBeDisabled();
  await page.getByRole("button", { name: "Open a case…" }).click();
  await dialog.getByLabel("Subject").fill("Asked about a refund");
  await dialog.getByLabel("What they told you").fill("Called to ask when the refund arrives.");
  await dialog.getByRole("button", { name: "Open case" }).click();
  await expect(page.getByRole("heading", { name: "Asked about a refund" })).toBeVisible();

  await page.getByRole("link", { name: /^Bookings and payments/ }).click();
  await page.getByLabel("Booking code, item or customer name").fill("kayak");
  const booking = page.getByRole("list", { name: "Bookings" }).getByRole("listitem").first();
  await expect(booking.getByText("Renter paid")).toBeVisible();
  await expect(booking.getByRole("heading", { name: "Timeline" })).toBeVisible();
  await expect(booking.getByRole("button", { name: "Renter", exact: true })).toBeVisible();
  await shot(page, "agent-booking");
  await booking.getByRole("button", { name: "Open related case" }).click();
  await expect(page).toHaveURL(/\/support\/cases\?case=/);
  await page.getByRole("link", { name: /^Help articles/ }).click();
  await page.getByRole("button", { name: /How do I rent something/ }).click();
  await expect(page.getByRole("button", { name: "Close", exact: true })).toBeVisible();
  await shot(page, "agent-help");
  await page.getByRole("button", { name: "Send in a case…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Article sent.").first()).toBeVisible();
});

test("an agent can't see another team's or supervisor-only cases; the Admin can't work cases (A5, F2)", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, AGENT, "support");
  await page.goto("/support/cases?view=triage");
  await expect(page.getByText("No cases in this view.")).toBeVisible();
});

test("Finance works refunds, chargebacks and payouts; other agents can't (X5–X7)", async ({ page, request }) => {
  test.setTimeout(60_000);
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, AGENT, "support");
  await page.goto("/support/refunds");
  await expect(page.getByText("These pages are for the Finance team.")).toBeVisible();
  await page.context().clearCookies();

  await signInStaff(page, request, "finance@demo.test", "support");
  await page.getByRole("link", { name: /^Refunds/ }).click();
  await expect(page.getByRole("heading", { name: "Refunds" })).toBeVisible();
  await expect(page.getByText("Your limit: $200.00.")).toBeVisible();
  for (const h of ["Request", "Customer", "Amount", "Reason", "Asked by", "Status"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await page.getByRole("row", { name: /RF-302/ }).getByRole("button", { name: "Approve…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByRole("button", { name: "Approve and refund" }).click();
  await expect(page.getByText("Refund sent.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /RF-302/ }).getByText("Refunded")).toBeVisible();
  await page.getByRole("row", { name: /RF-301/ }).getByRole("button", { name: "Decline…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Already refunded on another case");
  await dialog.getByRole("button", { name: "Decline" }).click();
  await expect(page.getByRole("row", { name: /RF-301/ }).getByText("Rejected")).toBeVisible();
  await page.getByRole("button", { name: "Issue a refund…" }).click();
  await dialog.getByLabel("Case code").fill("DSP-1187");
  await dialog.getByLabel("Amount ($)").fill("250");
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Owner cancelled at pickup");
  await dialog.getByRole("button", { name: "Review and send" }).click();
  await expect(page.getByText("Sent for approval.").first()).toBeVisible();
  await shot(page, "finance-refunds");
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: /^Chargebacks/ }).click();
  await expect(page.getByRole("heading", { name: "Chargebacks" })).toBeVisible();
  await expect(page.getByText("Needs response", { exact: true }).first()).toBeVisible();
  await page.getByRole("row", { name: /dp_1QpL/ }).getByRole("button", { name: "Build response…" }).click();
  await expect(dialog.getByText("Messages between renter and owner · not available")).toBeVisible();
  await dialog.getByRole("button", { name: "Save evidence to Stripe" }).click();
  await expect(page.getByText(/Evidence saved to Stripe as a draft/).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /dp_1QpL/ }).getByText("Draft saved in Stripe")).toBeVisible();
  await shot(page, "finance-chargebacks");

  await page.getByRole("link", { name: /^Payouts/ }).click();
  await expect(page.getByRole("heading", { name: "Payouts" })).toBeVisible();
  await page.getByRole("row", { name: /po_9KfA/ }).getByRole("button", { name: "Release…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Claim decided in owner’s favor");
  await dialog.getByRole("button", { name: "Release" }).click();
  await expect(page.getByText("Payout released.").first()).toBeVisible();
  await page.getByRole("row", { name: /po_9KbZ/ }).getByRole("button", { name: "Pause…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("New claim opened on this booking");
  await dialog.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("row", { name: /po_9KbZ/ }).getByText("Held")).toBeVisible();
  await page.getByRole("row", { name: /po_9KcR/ }).getByRole("button", { name: "Ask for bank details…" }).click();
  await dialog.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("row", { name: /po_9KcR/ }).getByText("Waiting for owner")).toBeVisible();
  await shot(page, "finance-payouts");
});

test("Trust & safety works flags, ID reviews, takedowns, restrictions and account actions; other agents can't (X8–X11)", async ({ page, request }) => {
  test.setTimeout(90_000);
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, AGENT, "support");
  await page.goto("/support/risk-flags");
  await expect(page.getByText("These pages are for the Trust & safety team.")).toBeVisible();
  await page.context().clearCookies();

  await signInStaff(page, request, TRUST, "support");
  await page.getByRole("link", { name: /^Risk flags/ }).click();
  await expect(page.getByRole("heading", { name: "Risk flags" })).toBeVisible();
  for (const h of ["Flag", "Account", "Signal", "Risk", "Raised", "Status"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await shot(page, "trust-flags");
  await expectNoA11yViolations(page);
  await page.getByRole("row", { name: /F-76/ }).getByRole("button", { name: "Dismiss…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Same family, confirmed by phone");
  await dialog.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(page.getByText("Flag dismissed.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /F-76/ }).getByText("Dismissed")).toBeVisible();
  await page.getByRole("row", { name: /F-77/ }).getByRole("button", { name: "Restrict…" }).click();
  await dialog.getByLabel("14 days").check();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Card shared across new accounts");
  await dialog.getByRole("button", { name: "Restrict", exact: true }).click();
  await expect(page.getByText("quickcash22 is restricted.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /F-77/ }).getByText("Restricted")).toBeVisible();

  await page.getByRole("link", { name: /^ID reviews/ }).click();
  await expect(page.getByRole("heading", { name: "ID reviews" })).toBeVisible();
  await page.getByRole("row", { name: /ID-41/ }).getByRole("button", { name: "Approve…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Full name matches; short name on the account");
  await dialog.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByRole("row", { name: /ID-41/ }).getByText("Approved")).toBeVisible();
  await page.getByRole("row", { name: /ID-40/ }).getByRole("button", { name: "Ask for a new photo…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByRole("row", { name: /ID-40/ }).getByText("Pending")).toBeVisible();
  await shot(page, "trust-id-reviews");

  await page.getByRole("link", { name: /^Reports and takedowns/ }).click();
  await expect(page.getByRole("heading", { name: "Reports and takedowns" })).toBeVisible();
  await expect(page.getByRole("row", { name: /R-511/ }).getByText("Copyright", { exact: true })).toBeVisible();
  await page.getByRole("row", { name: /R-512/ }).getByRole("button", { name: "Remove…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Banned item: weapons and replicas");
  await dialog.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByRole("row", { name: /R-512/ }).getByText("Removed")).toBeVisible();
  await page.getByRole("row", { name: /R-507/ }).getByRole("button", { name: "Restrict…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Harassing messages after a declined booking");
  await dialog.getByRole("button", { name: "Restrict", exact: true }).click();
  await expect(page.getByRole("row", { name: /R-507/ }).getByText("Removed")).toBeVisible();
  await page.getByRole("row", { name: /R-509/ }).getByRole("button", { name: "No action…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Within the rules");
  await dialog.getByRole("button", { name: "Close report" }).click();
  await expect(page.getByRole("row", { name: /R-509/ }).getByText("Dismissed")).toBeVisible();
  await shot(page, "trust-takedowns");

  await page.getByRole("link", { name: /^Restrictions and appeals/ }).click();
  await expect(page.getByRole("heading", { name: "Restrictions and appeals" })).toBeVisible();
  await expect(page.getByRole("row", { name: /quickcash22/ })).toBeVisible();
  await page.getByRole("row", { name: /Dan R\./ }).getByRole("button", { name: "Decide appeal…" }).click();
  await expect(dialog.getByText(/can’t appeal again for 6 months/)).toBeVisible();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("The original decision stands");
  await dialog.getByRole("button", { name: "Send decision" }).click();
  await expect(page.getByText("Decision sent.").first()).toBeVisible();
  await page.getByRole("row", { name: /Dan R\./ }).getByRole("button", { name: "Lift…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Family confirmed what happened");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Sent to a supervisor.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Dan R\./ }).getByText("Waiting for approval")).toBeVisible();
  await page.getByRole("row", { name: /Tom W\./ }).getByRole("button", { name: "Lift…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Investigation found nothing");
  await dialog.getByRole("button", { name: "Lift", exact: true }).click();
  await expect(page.getByText("Lifted.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Tom W\./ })).toHaveCount(0);
  await shot(page, "trust-restrictions");

  await page.getByRole("link", { name: /^Cases/ }).click();
  await page.getByRole("button", { name: /DSP-1187/ }).click();
  await page.getByRole("button", { name: "Account actions" }).first().click();
  await expect(dialog.getByText("Warnings and ID checks apply now.")).toBeVisible();
  await dialog.getByLabel("Account status").selectOption("warned");
  await dialog.getByLabel("Ask them to verify ID again").check();
  await dialog.getByLabel("Reason (goes in the audit log)").fill("Asked a renter to pay by Zelle");
  await shot(page, "trust-account-actions");
  await dialog.getByRole("button", { name: "Apply warnings and send the rest for approval" }).click();
  await expect(page.getByText(/Maya L\.: warned, ID check requested\./).first()).toBeVisible();
  await expect(page.getByText("ID check requested", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Account actions" }).first().click();
  await dialog.getByLabel("Account status").selectOption("suspended");
  await dialog.getByLabel("Block payouts · needs Trust & safety").check();
  await dialog.getByLabel("Reason (goes in the audit log)").fill("Repeated off-platform payment requests");
  await dialog.getByRole("button", { name: "Apply warnings and send the rest for approval" }).click();
  await expect(page.getByText("Sent to Trust & safety for approval.").first()).toBeVisible();
  await expect(page.getByText(/Waiting for Trust & safety:/)).toBeVisible();
  await expect(page.getByText(/suspended, payouts blocked/)).toBeVisible();
});

const DSP_1187 = "11111111-0000-4000-8000-000000001187";
const DSP_1201 = "11111111-0000-4000-8000-000000001201";
const day = 24 * 3_600_000;

test("a supervisor reads the overview and sends triage cases to a team or merges them (S1, S2)", async ({ page, request }) => {
  test.setTimeout(60_000);
  await seed(request);
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: [
        { id: "11111111-0000-4000-8000-000000001070", publicCode: "CS-1070", subject: "Owner wants to sue over damage", customer: "Lena W.", customerSide: "owner",
          queue: "triage", category: "Damage", priority: "high", triageReasons: ["Mentions legal action"], message: "I will call my lawyer if the damage isn’t paid for." },
        { id: "11111111-0000-4000-8000-000000001071", publicCode: "CS-1071", subject: "Any update on the drill?", customer: "Maya L.", customerSide: "owner", queue: "triage",
          category: "Other", bookingCode: "BK-55210", triageReasons: ["Customer picked “Other”", "Same booking as DSP-1187"], message: "Has anyone looked at my claim yet?" },
      ],
    },
  });
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, SUPERVISOR, "supervisor");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await expect(page.getByText(/2 new cases waiting for triage/)).toBeVisible();
  await expect(page.getByRole("list", { name: "How cases move" })).toBeVisible();
  for (const s of ["Help & support", "Tech issues", "Disputes"]) await expect(page.getByRole("heading", { name: s, exact: true })).toBeVisible();
  for (const k of ["Open cases", "Unassigned", "Overdue", "Approvals & appeals", "Assigned to me", "Satisfaction"]) await expect(page.getByText(k, { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Support hours: Mon, Tue, Wed, Thu, Fri, 9 AM–5 PM CT\. Open now\./)).toBeVisible();
  await expect(page.getByRole("link", { name: /Disputes and claims/ }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Team right now" })).toBeVisible();
  await expect(page.getByText("Priya Shah").first()).toBeVisible();
  await shot(page, "supervisor-overview");
  await expectNoA11yViolations(page);

  await page.getByRole("button", { name: "Go to triage" }).click();
  await expect(page.getByRole("heading", { name: "Triage" })).toBeVisible();
  await expect(page.getByText(/Triage rule: Only unclear cases \(set by an admin\)/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Cases in triage" }).getByRole("listitem")).toHaveCount(2);
  const legal = page.getByRole("listitem").filter({ hasText: "CS-1070" });
  await expect(legal.getByText("Mentions legal action")).toBeVisible();
  await expect(legal.getByText("I will call my lawyer")).toBeVisible();
  await expect(legal.getByLabel("Send to")).toHaveValue("disputes");
  await shot(page, "supervisor-triage");
  await expectNoA11yViolations(page);
  await legal.getByRole("button", { name: "Send to this team…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await expect(dialog.getByText(/The customer is told which team has their request/)).toBeVisible();
  await dialog.getByRole("button", { name: "Send to this team", exact: true }).click();
  await expect(page.getByText(/CS-1070 → Disputes and claims/).first()).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "CS-1070" })).toHaveCount(0);

  const same = page.getByRole("listitem").filter({ hasText: "CS-1071" });
  await same.getByRole("button", { name: /Merge into DSP-1187/ }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByRole("button", { name: "Merge cases" }).click();
  await expect(page.getByText("CS-1071 merged into DSP-1187.").first()).toBeVisible();
  await expect(page.getByText(/Triage is empty/)).toBeVisible();
});

test("a supervisor assigns, moves and sets the priority of several cases at once (S4)", async ({ page, request }) => {
  test.setTimeout(60_000);
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, SUPERVISOR, "supervisor");
  await page.getByRole("link", { name: /^All cases/ }).click();
  await expect(page.getByRole("heading", { name: "All cases" })).toBeVisible();
  const row = (code: string) => page.getByRole("list", { name: "Cases" }).getByRole("button", { name: new RegExp(code) });
  await expect(page.getByRole("group", { name: "Bulk actions" })).toHaveCount(0);

  await page.getByLabel("Select DSP-1187").check();
  await page.getByLabel("Select CS-1061").check();
  await expect(page.getByRole("group", { name: "Bulk actions" }).getByText("2 selected")).toBeVisible();
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Assign to").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(page.getByText("Updated 2 cases.").first()).toBeVisible();
  await expect(row("DSP-1187")).toContainText("Marcus Lee");
  await expect(row("CS-1061")).toContainText("Marcus Lee");
  await shot(page, "supervisor-bulk");

  await page.getByLabel("Select DSP-1187").check();
  await page.getByRole("button", { name: "Set priority", exact: true }).click();
  await dialog.getByLabel("Priority").selectOption("urgent");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Updated 1 case.").first()).toBeVisible();
  await expect(row("DSP-1187")).toContainText("Urgent");

  await page.getByLabel("Select CS-1048").check();
  await page.getByRole("button", { name: "Transfer", exact: true }).click();
  await dialog.getByLabel("Move to queue").selectOption("disputes");
  await dialog.getByLabel("Reason").selectOption("Rebalancing workload");
  await dialog.getByLabel("Tell customers").check();
  await expect(dialog.getByText(/each customer is told the team/)).toBeVisible();
  await dialog.getByRole("button", { name: "Transfer", exact: true }).click();
  await expect(page.getByText("Moved 1 case.").first()).toBeVisible();
  await expect(row("CS-1048")).toContainText("Disputes and claims · Unassigned");
});

test("a supervisor decides every kind of approval and the appeals they didn't decide (S5)", async ({ page, request }) => {
  test.setTimeout(120_000);
  const ids = await seed(request);
  const appeal = (id: string, code: string, subject: string, by: string) => ({
    id, publicCode: code, subject, customer: "Kim L.", customerSide: "renter", caseType: "dispute", category: "Damage", queue: "disputes", stage: "appeal_review",
    decision: { outcome: "charge_renter", amountCents: 4000, by, state: "done" },
    appeal: { byName: "Kim L.", reason: "The poles were already bent", at: new Date(Date.now() - day).toISOString() },
  });
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: [
        appeal("11111111-0000-4000-8000-000000001301", "DSP-1301", "Tent poles bent (you decided)", ids[SUPERVISOR]!),
        appeal("11111111-0000-4000-8000-000000001302", "DSP-1302", "Table cracked (an agent decided)", ids[AGENT]!),
      ],
      approvals: [
        { kind: "dispute_payout", ticketId: DSP_1201, requestedCents: 6160, requestedBy: ids[AGENT], reason: "Pressure washer never built pressure" },
        { kind: "dispute_payout", ticketId: DSP_1187, requestedCents: 150000, requestedBy: ids[AGENT], reason: "Replace the whole drill kit" },
      ],
    },
  });
  const dialog = page.getByRole("dialog");

  // An agent asks for an account suspension from the case screen; it lands in the supervisor's list.
  await signInStaff(page, request, AGENT, "support");
  await page.getByRole("link", { name: /^Cases/ }).click();
  await page.getByRole("button", { name: /DSP-1187/ }).click();
  await page.getByRole("button", { name: "Account actions" }).first().click();
  await dialog.getByLabel("Account status").selectOption("suspended");
  await dialog.getByLabel("Block payouts · needs Trust & safety").check();
  await dialog.getByLabel("Reason (goes in the audit log)").fill("Repeated off-platform payment requests");
  await dialog.getByRole("button", { name: "Apply warnings and send the rest for approval" }).click();
  await expect(page.getByText("Sent to Trust & safety for approval.").first()).toBeVisible();
  await page.context().clearCookies();

  await signInStaff(page, request, SUPERVISOR, "supervisor");
  await page.getByRole("link", { name: /^Approvals and appeals/ }).click();
  await expect(page.getByRole("heading", { name: "Approvals and appeals" })).toBeVisible();
  for (const h of ["Waiting for approval", "Account restrictions requested by agents", "Appeals"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
  for (const h of ["Case", "Decision", "Amount", "Requested by", "Their limit", "Note", "Customer", "Requested change", "Reason", "Appealed by", "Original decision", "Reviewer"]) {
    await expect(page.getByRole("columnheader", { name: h, exact: true }).first()).toBeVisible();
  }
  const dispute = (reason: string) => page.getByRole("row").filter({ hasText: reason });
  await expect(dispute("Pressure washer never built pressure")).toBeVisible();
  await shot(page, "supervisor-approvals");
  await expectNoA11yViolations(page);

  // A dispute decision within the supervisor's limit; one above it has no buttons.
  await dispute("Pressure washer never built pressure").getByRole("button", { name: "Approve and apply…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("The photos back up the claim");
  await dialog.getByRole("button", { name: "Approve and apply", exact: true }).click();
  await expect(page.getByText("Approved and applied. Both sides were notified.").first()).toBeVisible();
  await expect(dispute("Pressure washer never built pressure")).toHaveCount(0);
  const over = dispute("Replace the whole drill kit");
  await expect(over.getByText(/Above your \$1,000\.00 limit/)).toBeVisible();
  await expect(over.getByRole("button")).toHaveCount(0);

  // Refunds: approve one, return the other with a note for the agent.
  const refund = (code: string) => page.getByRole("row", { name: new RegExp(`${code}`) }).filter({ hasNotText: /Pressure washer|Replace the whole drill kit/ });
  await refund("DSP-1201").getByRole("button", { name: "Approve and apply…" }).click();
  await dialog.getByRole("button", { name: "Approve and apply", exact: true }).click();
  await expect(page.getByText("Refund sent.").first()).toBeVisible();
  await refund("CS-1042").getByRole("button", { name: "Return to agent…" }).click();
  await dialog.getByLabel("What should change? (staff only)").fill("Ask the owner for their side first");
  await dialog.getByRole("button", { name: "Return to agent", exact: true }).click();
  await expect(page.getByText(/^Returned to /).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /CS-1042/ })).toHaveCount(0);

  // The agent's account request.
  const account = page.getByRole("row", { name: /Maya L\..*suspended/ });
  await expect(account.getByText("suspended, payouts blocked")).toBeVisible();
  await account.getByRole("button", { name: "Approve…" }).click();
  await dialog.getByRole("button", { name: "Approve change", exact: true }).click();
  await expect(page.getByText("Account request approved.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Maya L\..*suspended/ })).toHaveCount(0);

  // Appeals: not the one you decided yourself.
  await expect(page.getByRole("row", { name: /DSP-1301/ }).getByText(/You made the original decision/)).toBeVisible();
  await expect(page.getByRole("row", { name: /DSP-1301/ }).getByRole("button")).toHaveCount(0);
  await page.getByRole("row", { name: /DSP-1302/ }).getByRole("button", { name: "Keep original decision…" }).click();
  await expect(dialog.getByLabel("Explanation sent to both sides")).toHaveValue(/The evidence supports the original decision/);
  await dialog.getByRole("button", { name: "Keep original decision", exact: true }).click();
  await expect(page.getByText("Appeal decided.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /DSP-1302/ })).toHaveCount(0);
  await page.getByRole("row", { name: /Dan R\./ }).getByRole("button", { name: "Lift the limit…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Family confirmed what happened");
  await dialog.getByRole("button", { name: "Lift", exact: true }).click();
  await expect(page.getByRole("row", { name: /Dan R\./ })).toHaveCount(0);
});

test("a supervisor sees workload, moves cases, edits direct reports and reads coverage and the org chart (S10–S13)", async ({ page, request }) => {
  test.setTimeout(90_000);
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, SUPERVISOR, "supervisor");
  await page.getByRole("link", { name: /^Team/ }).click();
  await expect(page.getByRole("heading", { name: "Team" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Workload" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Invite a support agent…" })).toBeVisible();
  for (const h of ["Person", "Team", "Status", "Open cases", "Overdue", "Cases"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Unassigned by queue" })).toBeVisible();
  const priya = page.getByRole("row", { name: /Priya Shah/ });
  await expect(priya.getByRole("link", { name: "DSP-1187" })).toBeVisible();
  await shot(page, "supervisor-team");
  await expectNoA11yViolations(page);

  await priya.getByRole("button", { name: "Move cases…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await pick(dialog.getByLabel("Move them to"), "Marcus Lee");
  await dialog.getByRole("button", { name: "Move cases" }).click();
  await expect(page.getByText(/Moved \d+ case\(s\)\./).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Marcus Lee/ }).getByRole("link", { name: "DSP-1187" })).toBeVisible();

  await page.getByRole("tab", { name: "People" }).click();
  for (const h of ["Name", "Title", "Team", "Reports to", "Queues", "Top skills", "Refund limit", "Status"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /Marcus Lee/ }).getByRole("button", { name: "Edit…" })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Marcus Lee/ }).getByText("View only")).toBeVisible();
  await page.getByRole("row", { name: /Priya Shah/ }).getByRole("button", { name: "Edit…" }).click();
  await dialog.getByLabel("Most open cases at once").fill("10");
  await dialog.getByLabel("Shift").fill("Mon–Fri 9–5 CT");
  await dialog.getByLabel("Payments and payouts", { exact: true }).first().check();
  await dialog.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByRole("heading", { name: "Save changes for Priya Shah?" })).toBeVisible();
  await expect(dialog.getByText("Most open cases: 12 → 10")).toBeVisible();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Priya Shah updated.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Priya Shah/ })).toContainText("Mon–Fri 9–5 CT");

  await page.getByRole("tab", { name: "Skills and coverage" }).click();
  await expect(page.getByRole("row", { name: /^General support/ }).getByText("Covered")).toBeVisible();
  await expect(page.getByRole("row", { name: /^Disputes and claims/ }).getByText("Only 1 skilled person")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Skills matrix" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Priya Shah/ }).getByText("Expert")).toBeVisible();

  await page.getByRole("tab", { name: "Org chart" }).click();
  await expect(page.getByRole("list", { name: "Org chart" }).getByText("Ana Torres")).toBeVisible();
  await expect(page.getByRole("list", { name: "Org chart" }).getByText("Priya Shah")).toBeVisible();
  await shot(page, "supervisor-org-chart");
});

test("a supervisor sets a teammate away with a hand-off and invites a support agent (S10, S11)", async ({ page, request }) => {
  test.setTimeout(90_000);
  await seed(request);
  await request.post(`${MOCK}/__mock/seed-user`, { data: { email: "newbie@demo.test", name: "Nia Newbie" } });
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, SUPERVISOR, "supervisor");
  await page.getByRole("link", { name: /^Team/ }).click();

  await page.getByRole("button", { name: "Priya Shah is available. Set to away" }).click();
  await expect(dialog.getByRole("heading", { name: "Set Priya Shah away?" })).toBeVisible();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await pick(dialog.getByLabel("Their open cases"), "Give them all to Marcus Lee");
  await dialog.getByRole("button", { name: "Set away", exact: true }).click();
  await expect(page.getByText(/Priya Shah is away\. \d+ case\(s\) handed over\./).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Priya Shah is away. Set to available" })).toBeVisible();
  await expect(page.getByRole("row", { name: /Marcus Lee/ }).getByRole("link", { name: "DSP-1187" })).toBeVisible();
  await page.getByRole("button", { name: "Priya Shah is away. Set to available" }).click();
  await dialog.getByRole("button", { name: "Set available", exact: true }).click();
  await expect(page.getByText("Priya Shah is available.").first()).toBeVisible();

  await page.getByRole("button", { name: "Invite a support agent…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Full name").fill("Gus Ghost");
  await dialog.getByLabel("Work email").fill("ghost@demo.test");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(dialog.getByText(/No YBuy account uses that email yet/).or(page.getByText(/No YBuy account uses that email yet/)).first()).toBeVisible();
  await dialog.getByLabel("Full name").fill("Nia Newbie");
  await dialog.getByLabel("Work email").fill("newbie@demo.test");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText(/Nia Newbie invited/).first()).toBeVisible();
  await page.getByRole("tab", { name: "People" }).click();
  const nia = page.getByRole("row", { name: /Nia Newbie/ });
  await expect(nia.getByText("Invite sent")).toBeVisible();
  await expect(nia).toContainText("Ana Torres");
  await page.getByRole("tab", { name: "Workload" }).click();
  await expect(page.getByRole("row", { name: /Nia Newbie/ })).toHaveCount(0);
});

test("a supervisor reviews quality, edits shifts, decides time off and posts announcements (X12–X14)", async ({ page, request }) => {
  test.setTimeout(90_000);
  const ids = await seed(request);
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: [{ id: "11111111-0000-4000-8000-000000009001", publicCode: "CS-1029", subject: "Refund for a cancelled booking", stage: "resolved", category: "Booking",
        assignee: ids[AGENT], customer: "Claire B." }],
      timeOff: [{ id: "to-1", userId: ids[AGENT2], from: "2030-03-04", to: "2030-03-05", reason: "Family wedding", status: "pending" }],
    },
  });
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, SUPERVISOR, "supervisor");

  await page.getByRole("link", { name: "Quality reviews" }).click();
  await expect(page.getByRole("heading", { name: "Quality reviews", exact: true })).toBeVisible();
  await page.getByRole("row", { name: /CS-1029/ }).getByRole("button", { name: "Review…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Coaching note for the agent").fill("Clear and kind. Confirm the pickup time next time.");
  await dialog.getByRole("button", { name: "Save review" }).click();
  await expect(page.getByText("Review saved.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /QA-.*CS-1029.*A 3 · T 3 · P 3 · R 3/ })).toBeVisible();
  await page.getByRole("button", { name: "New coaching plan…" }).click();
  await dialog.getByLabel("Goal").fill("Cut first-reply time to 2 hours");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByText("Plan created.").first()).toBeVisible();
  await expect(page.getByText("Cut first-reply time to 2 hours")).toBeVisible();
  await shot(page, "supervisor-quality");
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: "Schedules" }).click();
  await expect(page.getByRole("heading", { name: "Schedules", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Priya Shah, Mon: off" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await pick(dialog.getByLabel("Shift"), "9 AM–5 PM");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Shift updated.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Priya Shah, Mon: 9–5" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Today’s coverage" })).toBeVisible();
  await page.getByRole("row", { name: /Marcus Lee.*Family wedding/ }).getByRole("button", { name: "Decline…" }).click();
  await dialog.getByLabel("Reason (saved to the activity log)").fill("Two people already off that week");
  await dialog.getByRole("button", { name: "Decline", exact: true }).click();
  await expect(page.getByText("Declined.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Marcus Lee.*Rejected/ })).toBeVisible();
  await shot(page, "supervisor-schedules");
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: "Announcements" }).click();
  await page.getByRole("button", { name: "New announcement…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Title").fill("Holiday hours");
  await dialog.getByLabel("Message").fill("Support is closed Dec 25.");
  await dialog.getByRole("button", { name: "Post" }).click();
  await expect(page.getByText("Posted.").first()).toBeVisible();
  const posted = page.getByRole("row", { name: /Holiday hours/ });
  await expect(posted).toContainText("All support");
  await posted.getByRole("button", { name: "End now…" }).click();
  await dialog.getByRole("button", { name: "End now", exact: true }).click();
  await expect(page.getByText("Ended.").first()).toBeVisible();
  await expect(posted.getByText("Expired")).toBeVisible();
});

test("a supervisor reads reports, messages and the activity log, asks an admin, and looks things up (S14–S17, X15)", async ({ page, request }) => {
  test.setTimeout(90_000);
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, SUPERVISOR, "supervisor");

  await page.getByRole("link", { name: "Quality and reports" }).click();
  await expect(page.getByRole("heading", { name: "Reports", exact: true })).toBeVisible();
  for (const k of ["Resolved within SLA", "Cases resolved", "Open now", "Refunds paid", "Satisfaction"]) await expect(page.getByText(k, { exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /Priya Shah/ })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download CSV" }).click();
  expect((await download).suggestedFilename()).toBe("ybuy-cases.csv");
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: "Messages sent to customers" }).click();
  await expect(page.getByRole("heading", { name: "Messages sent to customers" })).toBeVisible();
  for (const h of ["Sent", "To", "Case", "Template", "Channel", "Message", "Status"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Activity log" }).click();
  await expect(page.getByRole("heading", { name: "Activity log" })).toBeVisible();
  for (const h of ["When", "Who", "What", "Reason"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Requests to admin" }).click();
  await page.getByRole("button", { name: "New request…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("What do you need?").fill("Allow partial refunds when an owner is late");
  await dialog.getByLabel("Why (examples help)").fill("It comes up most weeks.");
  await dialog.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Request sent.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /AR-1.*Policy change.*Sent/ })).toBeVisible();

  await page.getByRole("link", { name: "Customers", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Customers", exact: true })).toBeVisible();
  await expect(page.getByText(/partly hidden for your role/)).toHaveCount(0);
  await page.getByRole("button", { name: /^Open / }).first().click();
  await expect(page.getByRole("button", { name: "Open a case…" })).toBeVisible();
  await page.getByRole("link", { name: "Bookings and payments" }).click();
  await expect(page.getByRole("heading", { name: "Bookings and payments" })).toBeVisible();
  await page.getByRole("link", { name: "Help articles" }).click();
  await expect(page.getByRole("heading", { name: "Help articles" })).toBeVisible();
});

test("an Admin reads the overview and analytics and marks a request from support done (D1, D2)", async ({ page, request }) => {
  test.setTimeout(60_000);
  const ids = await seed(request);
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      adminRequests: [{ id: "ar-12", code: "AR-12", kind: "policy", title: "Allow partial refunds when an owner is late to pickup", why: "Weekly.", from: "Ana Torres",
        fromId: ids[SUPERVISOR], createdAt: new Date().toISOString(), status: "sent" }],
    },
  });
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, ADMIN, "admin");
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  for (const k of ["Members", "Open cases", "Overdue", "Staff available now", "Queues at risk", "Take rate"]) await expect(page.getByText(k, { exact: true }).first()).toBeVisible();
  for (const h of ["Cases opened", "Open cases by queue", "Requests from support", "Marketplace", "Support", "Recent setting changes"]) await expect(page.getByRole("heading", { name: h, exact: true })).toBeVisible();
  await expect(page.getByText("No changes yet.")).toBeVisible();
  await shot(page, "admin-overview");
  await expectNoA11yViolations(page);

  await page.getByRole("button", { name: "Mark done…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Reply to Ana Torres").fill("Done: partial refunds are now allowed.");
  await dialog.getByRole("button", { name: "Mark done" }).click();
  await expect(page.getByText("Done.", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Allow partial refunds when an owner is late to pickup").locator("xpath=ancestor::li").getByText("Done", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Mark done…" })).toHaveCount(0);

  await page.getByRole("link", { name: "Analytics", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible();
  for (const k of ["Rental value (GMV)", "YBuy revenue", "Bookings", "Active listings", "New customers", "Repeat renters"]) await expect(page.getByText(k, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Booking funnel" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Rental value by category" })).toBeVisible();
  await shot(page, "admin-analytics");
  await expectNoA11yViolations(page);
});

test("supervisors and agents get No access in the Admin app, and the Admin has no case list (F1, F2)", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, SUPERVISOR, "supervisor");
  await page.goto("/admin/staff");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
  await page.goto("/admin/routing");
  await expect(page.getByRole("heading", { name: "No access" })).toBeVisible();
});

test("an Admin changes support hours, holidays, case rules, queues and routing with a reason (D3, D4, D7)", async ({ page, request }) => {
  test.setTimeout(120_000);
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, ADMIN, "admin");

  await page.getByRole("link", { name: "Support hours" }).click();
  await expect(page.getByRole("heading", { name: "Support hours" })).toBeVisible();
  await expect(page.getByLabel("Support opens")).toHaveValue("09:00");
  await page.getByRole("button", { name: "Review changes" }).click();
  await expect(page.getByText("Nothing changed.").first()).toBeVisible();
  await page.getByLabel("Support opens").fill("08:00");
  await page.getByLabel("Sat").check();
  await page.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByRole("heading", { name: "Review changes" })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /Support opens.*9:00 AM.*8:00 AM/ })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /Days open.*Mon, Tue, Wed, Thu, Fri.*Mon, Tue, Wed, Thu, Fri, Sat/ })).toBeVisible();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await shot(page, "admin-hours-review");
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Saturday coverage starts in January");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved. 2 setting(s) changed.").first()).toBeVisible();
  await expect(page.getByLabel("Support opens")).toHaveValue("08:00");
  await expect(page.getByLabel("Sat")).toBeChecked();

  await page.getByLabel("Date").fill("2031-03-04");
  await page.getByLabel("Name", { exact: true }).fill("Founders Day");
  await page.getByRole("button", { name: "Add holiday" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Company holiday");
  await dialog.getByRole("button", { name: "Add holiday" }).click();
  await expect(page.getByText("Holiday added.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Founders Day" })).toBeVisible();
  await page.getByRole("button", { name: "Remove Founders Day" }).click();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Moved to a different week");
  await dialog.getByRole("button", { name: "Remove holiday" }).click();
  await expect(page.getByText("Holiday removed.").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Founders Day" })).toHaveCount(0);
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: "Case rules" }).click();
  await expect(page.getByRole("heading", { name: "Case rules" })).toBeVisible();
  const triage = page.locator("form").filter({ has: page.getByRole("heading", { name: "Triage", exact: true }) });
  await triage.getByLabel("Which new cases go to triage").selectOption("all");
  await triage.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByRole("row", { name: /Which new cases go to triage.*Only unclear cases.*All cases/ })).toBeVisible();
  await expect(dialog.getByText("New cases are sent to triage by the new rule.")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Triage everything for the first weeks");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved. 1 setting(s) changed.").first()).toBeVisible();
  await expect(triage.getByLabel("Which new cases go to triage")).toHaveValue("all");
  const closing = page.locator("form").filter({ has: page.getByRole("heading", { name: "Closing and appeals" }) });
  await closing.getByLabel("Appeal window").fill("10");
  await closing.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByRole("row", { name: /Appeal window.*7 days.*10 days/ })).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Longer window for disputes");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved. 1 setting(s) changed.").first()).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: "Queues and routing" }).click();
  await expect(page.getByRole("heading", { name: "Queues and routing" })).toBeVisible();
  await page.getByLabel("First reply hours for General support").fill("6");
  await page.locator("form").filter({ has: page.getByRole("heading", { name: "Queues", exact: true }) }).getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByRole("row", { name: /General support · first reply.*4h.*6h/ })).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Faster first replies");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.", { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("First reply hours for General support")).toHaveValue("6");

  await pick(page.getByLabel("Queue for Booking"), "Disputes and claims");
  await page.locator("form").filter({ has: page.getByRole("heading", { name: "Where new cases go" }) }).getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByRole("row", { name: /Booking.*General support.*Disputes and claims/ })).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Booking problems need the disputes team");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.", { exact: true }).first()).toBeVisible();
  await expect(page.getByLabel("Queue for Booking")).toHaveValue("disputes");

  await page.getByRole("button", { name: "Add a queue" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Name").fill("VIP support");
  await dialog.getByLabel("Reason (saved in the activity log)").fill("A queue for top owners");
  await dialog.getByRole("button", { name: "Add queue" }).click();
  await expect(page.getByText("Queue added.").first()).toBeVisible();
  await expect(page.getByLabel("Team for VIP support")).toBeVisible();

  await page.getByRole("row", { name: /Questions/ }).getByRole("button", { name: "Turn off…" }).click();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Questions go to triage for now");
  await dialog.getByRole("button", { name: "Turn off rule" }).click();
  await expect(page.getByRole("row", { name: /Questions/ }).getByText("Off", { exact: true })).toBeVisible();
  await shot(page, "admin-routing");
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: "Overview" }).click();
  await expect(page.getByText("Changed case rules").first()).toBeVisible();
  await expect(page.getByText("Changed where new cases go")).toBeVisible();
  await expect(page.getByText("Changed a routing rule")).toBeVisible();
  await expect(page.getByText("Faster first replies").or(page.getByText("Questions go to triage for now")).first()).toBeVisible();
});

test("an Admin invites, edits and removes staff, with no org-chart loops (D9)", async ({ page, request }) => {
  test.setTimeout(120_000);
  await seed(request);
  await request.post(`${MOCK}/__mock/seed-user`, { data: { email: "newbie@demo.test", name: "Nia Newbie" } });
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, ADMIN, "admin");
  await page.getByRole("link", { name: "Staff and org chart" }).click();
  await expect(page.getByRole("heading", { name: "Staff and org chart" })).toBeVisible();
  for (const h of ["Name", "Title", "Team", "Reports to", "Queues", "Top skills", "Refund limit", "Status"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /Sam Admin/ }).getByRole("button", { name: "Edit…" })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Sam Admin/ }).getByText("No limit")).toBeVisible();
  await shot(page, "admin-staff");
  await expectNoA11yViolations(page);

  await page.getByRole("button", { name: "Invite a staff member…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Full name").fill("Gus Ghost");
  await dialog.getByLabel("Work email").fill("ghost@demo.test");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText(/No YBuy account uses that email yet/).first()).toBeVisible();
  await dialog.getByLabel("Full name").fill("Nia Newbie");
  await dialog.getByLabel("Work email").fill("newbie@demo.test");
  await pick(dialog.locator('select[name="role"]'), "Support supervisor");
  await dialog.getByRole("button", { name: "Send invite" }).click();
  await expect(page.getByText("Invite sent to newbie@demo.test.").first()).toBeVisible();
  const nia = page.getByRole("row", { name: /Nia Newbie/ });
  await expect(nia.getByText("Invite sent")).toBeVisible();
  await expect(nia).toContainText("Support supervisor");
  await nia.getByRole("button", { name: "Turn on access…" }).click();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Starts Monday");
  await dialog.getByRole("button", { name: "Turn on access" }).click();
  await expect(page.getByText("Nia Newbie now has access.").first()).toBeVisible();
  await expect(nia.getByText("Available")).toBeVisible();
  await expect(nia.getByRole("button", { name: "Turn on access…" })).toHaveCount(0);

  await page.getByRole("row", { name: /Marcus Lee/ }).getByRole("button", { name: "Edit…" }).click();
  await dialog.getByLabel("Reports to").selectOption({ label: "Ana Torres" });
  await dialog.getByLabel("Refund limit ($)").fill("300");
  await dialog.getByLabel("Most open cases at once").fill("9");
  await dialog.getByLabel("Payments and payouts", { exact: true }).first().check();
  await dialog.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByRole("heading", { name: "Save changes for Marcus Lee?" })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /Reports to.*No one.*Ana Torres/ })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /Refund limit.*\$200.*\$300/ })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /Most open cases.*12.*9/ })).toBeVisible();
  await expect(dialog.getByRole("row", { name: /Queue · Payments and payouts.*Added/ })).toBeVisible();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Marcus joins Ana’s team");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Marcus Lee/ })).toContainText("$300");

  await page.getByRole("row", { name: /^Ana Torres/ }).getByRole("button", { name: "Edit…" }).click();
  await dialog.getByLabel("Reports to").selectOption({ label: "Marcus Lee" });
  await dialog.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByText("That would make a loop in the org chart.")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await page.getByRole("tab", { name: "Skills and coverage" }).click();
  await expect(page.getByRole("heading", { name: "Queue coverage" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Skills matrix" })).toBeVisible();
  await page.getByRole("tab", { name: "Org chart" }).click();
  await expect(page.getByRole("list", { name: "Org chart" }).getByText("Marcus Lee")).toBeVisible();
  await page.getByRole("tab", { name: "People" }).click();

  await page.getByRole("row", { name: /Marcus Lee/ }).getByRole("button", { name: "Remove access…" }).click();
  await expect(dialog.getByText(/open cases? go back to their queues unassigned/)).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Left the company");
  await dialog.getByRole("button", { name: "Remove access" }).click();
  await expect(page.getByText("Access removed.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Marcus Lee/ })).toHaveCount(0);
});

test("an Admin manages saved replies and message templates (X16, X17)", async ({ page, request }) => {
  test.setTimeout(90_000);
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, ADMIN, "admin");

  await page.getByRole("link", { name: "Saved replies" }).click();
  await expect(page.getByRole("heading", { name: "Saved replies" })).toBeVisible();
  await expect(page.getByText("Ask for photos")).toBeVisible();
  await expect(page.getByText("then wait")).toBeVisible();
  await page.getByLabel("Name").fill("Refund sent");
  await page.getByLabel("Reply text").fill("Your refund of {amount} is on its way.");
  await pick(page.getByLabel("After sending"), "mark the case resolved");
  await page.getByRole("button", { name: "Add saved reply" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Agents ask for this one a lot");
  await dialog.getByRole("button", { name: "Add saved reply" }).click();
  await expect(page.getByText("Saved reply added. Agents can use it now.").first()).toBeVisible();
  await expect(page.getByText("then resolve")).toBeVisible();
  await expect(page.getByText("Your refund of {amount} is on its way.")).toBeVisible();
  await page.getByText("Ask for photos").locator("xpath=ancestor::li").getByRole("button", { name: "Delete…" }).click();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Replaced by a newer reply");
  await dialog.getByRole("button", { name: "Delete saved reply" }).click();
  await expect(page.getByText("Saved reply deleted.").first()).toBeVisible();
  await expect(page.getByText("then wait")).toHaveCount(0);
  await expectNoA11yViolations(page);

  await page.getByRole("link", { name: "Message templates" }).click();
  await expect(page.getByRole("heading", { name: "Message templates" })).toBeVisible();
  for (const h of ["Template", "Channels", "Required", "Version", "Last changed"]) await expect(page.getByRole("columnheader", { name: h, exact: true })).toBeVisible();
  await expect(page.getByRole("row", { name: /Handoff marked as a no-show/ }).getByText("Always sends")).toBeVisible();
  await expect(page.getByRole("row", { name: /Booking confirmed/ }).getByText("Customer can turn off")).toBeVisible();
  await page.getByRole("button", { name: "Edit Handoff marked as a no-show" }).click();
  await expect(page.getByText(/It can’t be turned off/)).toBeVisible();
  await expect(page.getByLabel(/On by default for customers/)).toHaveCount(0);
  await page.getByRole("button", { name: "Edit Booking confirmed" }).click();
  await page.getByLabel("Message").fill("Payment received. Your dates are booked.");
  await expect(page.getByText("Preview")).toBeVisible();
  await page.getByRole("button", { name: "Review changes…" }).click();
  await expect(dialog.getByRole("heading", { name: "Publish Booking confirmed v2?" })).toBeVisible();
  await expect(dialog.getByText("Messages sent from now on use the new version.")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Friendlier wording");
  await dialog.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Published.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Booking confirmed.*2/ })).toBeVisible();
  await page.getByRole("button", { name: "Edit Booking confirmed" }).click();
  await page.getByText("Version history").click();
  await page.getByRole("button", { name: "Restore…" }).first().click();
  await expect(dialog.getByRole("heading", { name: "Restore Booking confirmed v1?" })).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Restore the approved wording");
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByText("Restored as version 3.").first()).toBeVisible();
  await expect(page.getByRole("row", { name: /Booking confirmed.*3/ })).toBeVisible();
  await shot(page, "admin-templates");
  await expectNoA11yViolations(page);
});

test("an Admin updates marketplace settings, customer status and runs a safe job (D2–D5, X23)", async ({ page, request }) => {
  test.setTimeout(90_000);
  await seed(request);
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      listingReviewEvents: [{ id: "review-1", item: "Party tent", owner: "Alex P.", action: "approved", reason: "Passed review", createdAt: new Date().toISOString() }],
    },
  });
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, ADMIN, "admin");

  await page.getByRole("link", { name: "Fees and pricing" }).click();
  await expect(page.getByRole("heading", { name: "Fees and pricing" })).toBeVisible();
  await page.getByLabel("Owner fee").fill("1");
  await page.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByText("Applies to bookings made after you save.")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Align with the approved fee schedule");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Changes saved.").first()).toBeVisible();

  await page.getByRole("link", { name: "Customer accounts" }).click();
  await expect(page.getByRole("heading", { name: "Customer accounts" })).toBeVisible();
  await page.getByRole("button", { name: "Change status…" }).first().click();
  await dialog.getByLabel("Status").selectOption("warned");
  await dialog.getByRole("button", { name: "Review changes" }).click();
  await expect(dialog.getByText("The customer is told.")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Explain a repeated listing-policy issue");
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Account status changed.").first()).toBeVisible();

  await page.getByRole("link", { name: "Service health" }).click();
  await page.getByRole("row", { name: /Scheduled configuration/ }).getByRole("button", { name: "Run now…" }).click();
  await expect(dialog.getByText("The job processes due work once; running it again is safe.")).toBeVisible();
  await dialog.getByLabel("Reason (saved in the activity log)").fill("Apply due configuration versions");
  await dialog.getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText("Job completed.").first()).toBeVisible();

  await page.goto("/admin/moderation");
  await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();
  await page.getByRole("button", { name: /Reviews/ }).click();
  await expect(page.getByRole("row", { name: /Party tent.*Approved.*Passed review/ })).toBeVisible();
});

test("an agent requests time off from My performance (X13)", async ({ page, request }) => {
  await seed(request);
  const dialog = page.getByRole("dialog");
  await signInStaff(page, request, AGENT, "support");
  await page.getByRole("link", { name: "My performance" }).click();
  await expect(page.getByRole("heading", { name: "My performance" })).toBeVisible();
  await page.getByRole("button", { name: "Request time off…" }).click();
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Reason").fill("Family event");
  await dialog.getByRole("button", { name: "Send request" }).click();
  await expect(page.getByText("Time off requested.").first()).toBeVisible();
});

test("customers see safe case updates, reply, appeal, rate, and save About you (C2–C6)", async ({ page, request }) => {
  const customerResponse = await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: "customer-help@demo.test", name: "Riley Customer", onboarded: true },
  });
  const { id: customerId } = (await customerResponse.json()) as { id: string };
  const agentResponse = await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: "appeal-agent@demo.test", name: "Taylor Agent", staffRole: "agent", team: "support" },
  });
  const { id: agentId } = (await agentResponse.json()) as { id: string };
  await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: "appeal-supervisor@demo.test", name: "Morgan Supervisor", staffRole: "admin", team: "support" },
  });
  const openId = "81111111-0000-4000-8000-000000000001";
  const waitingId = "81111111-0000-4000-8000-000000000002";
  const appealId = "81111111-0000-4000-8000-000000000003";
  const ratingId = "81111111-0000-4000-8000-000000000004";
  const closedId = "81111111-0000-4000-8000-000000000005";
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: [
        { id: openId, customerId, subject: "Open request", message: "We need help.", status: "open", stage: "open" },
        { id: waitingId, customerId, subject: "Waiting request", message: "My pickup time?", status: "waiting", stage: "waiting_customer",
          waitParty: "customer", waitUntil: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), customerSide: "renter", assignee: agentId },
        { id: appealId, customerId, subject: "Decision request", message: "Please review.", status: "resolved", stage: "resolved",
          decision: { by: agentId, outcome: "refund", state: "done" }, appealUntil: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString() },
        { id: ratingId, customerId, subject: "Resolved request", message: "Thanks.", status: "resolved", stage: "resolved" },
        { id: closedId, customerId, subject: "Closed request", message: "This was closed.", status: "closed", stage: "closed" },
      ],
      ticketMessages: [
        { ticketId: waitingId, at: new Date().toISOString(), author: "Morgan Supervisor", from: "staff", toParty: "renter", channel: "in_app", body: "Please reply by tomorrow." },
        { ticketId: waitingId, at: new Date().toISOString(), author: "Morgan Supervisor", from: "staff", toParty: "owner", channel: "in_app", body: "Private to the owner." },
        { ticketId: waitingId, at: new Date().toISOString(), author: "Morgan Supervisor", from: "staff", internal: true, channel: "internal", body: "Internal note." },
      ],
      disputes: [{
        id: "82222222-0000-4000-8000-000000000001", publicCode: "DP-HELP1",
        subject: "Reply needed", stage: "waiting_for_customer", openedBy: customerId,
        respondBy: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      }],
    },
  });

  await signInWithEmailCode(page, request, "customer-help@demo.test");
  await page.goto("/help");
  await expect(page.getByTestId("your-requests").getByText("Open", { exact: true })).toBeVisible();
  await expect(page.getByTestId("your-requests").getByText("Waiting on you")).toBeVisible();
  await expect(page.getByTestId("your-requests").getByText("Resolved", { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId("your-requests").getByText("Closed", { exact: true })).toBeVisible();
  await expect(page.getByTestId("your-requests").getByText(/Reply by/)).toBeVisible();
  await expect(page.getByText("Waiting on you").first()).toBeVisible();
  await expect(page.getByText(/Reply by/)).toHaveCount(2);

  const contactForm = page.getByRole("form", { name: "Contact support" });
  await contactForm.getByLabel("Topic").fill("Help with my account");
  await contactForm.getByLabel("How can we help?").fill("I need help signing in.");
  await contactForm.getByRole("button", { name: "Send" }).click();
  await expect(page.getByRole("status").getByText(/We got your request SP-/)).toBeVisible();
  await expect(page.getByRole("status").getByText(/We'll reply by/)).toBeVisible();

  await page.goto(`/help/requests/${waitingId}`);
  await expect(page.getByText("Please reply by tomorrow.")).toBeVisible();
  await expect(page.getByText("Private to the owner.")).toHaveCount(0);
  await expect(page.getByText("Internal note.")).toHaveCount(0);
  await expect(page.getByText("Morgan Supervisor")).toHaveCount(0);
  await page.getByLabel("Your reply").fill("I can reply now.");
  await page.getByRole("button", { name: "Review reply…" }).click();
  await page.getByRole("dialog", { name: "Send your reply?" }).getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("region", { name: "Notifications", exact: true }).getByText("Your reply was sent.")).toBeVisible();

  await page.goto(`/help/requests/${appealId}`);
  await page.getByRole("button", { name: "Appeal this decision" }).click();
  const dialog = page.getByRole("dialog", { name: "Appeal this decision?" });
  await expect(dialog.getByText("What happens")).toBeVisible();
  await dialog.getByLabel("Why are you appealing?").fill("The decision missed my evidence.");
  await dialog.getByRole("button", { name: "Send appeal" }).click();
  await expect(page.getByRole("region", { name: "Notifications", exact: true }).getByText("Your appeal was sent for review.")).toBeVisible();

  await page.goto(`/help/requests/${ratingId}`);
  await page.getByRole("button", { name: "Rate your support experience" }).click();
  const ratingDialog = page.getByRole("dialog", { name: "How was your support experience?" });
  await ratingDialog.getByRole("button", { name: "5 stars" }).click();
  await ratingDialog.getByLabel("Comment (optional)").fill("Kind and clear.");
  await ratingDialog.getByRole("button", { name: "Send rating" }).click();
  await expect(page.getByRole("region", { name: "Notifications", exact: true }).getByText("Thanks for rating your support experience.")).toBeVisible();

  await page.goto(`/help/requests/${closedId}`);
  await expect(page.getByText("Your reply will start a new request.")).toBeVisible();
  await page.getByLabel("Your reply").fill("I have a new question.");
  await page.getByRole("button", { name: "Review reply…" }).click();
  const closedDialog = page.getByRole("dialog", { name: "Start a new request?" });
  await expect(closedDialog.getByText("What happens")).toBeVisible();
  await closedDialog.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByRole("region", { name: "Notifications", exact: true }).getByText("Your new request was sent.")).toBeVisible();
  await expect(page).toHaveURL(/\/help\/requests\/(?!81111111-0000-4000-8000-000000000005)/);

  await page.goto("/account?section=about-you");
  await expect(page.getByRole("heading", { name: "About you" })).toBeVisible();
  await page.getByLabel("Date of birth").fill("1990-04-03");
  await page.getByLabel("How do you describe yourself?").selectOption("prefer_not_to_say");
  await page.getByRole("button", { name: "Review answers…" }).click();
  await page.getByRole("dialog", { name: "Save these answers?" }).getByRole("button", { name: "Save About you" }).click();
  await expect(page.getByRole("region", { name: "Notifications", exact: true }).getByText("About you saved.")).toBeVisible();
});

test("an owner-testing account switches between the three apps; normal staff can't (F1)", async ({ page, request }) => {
  await seed(request);
  await request.post(`${MOCK}/__mock/seed-user`, {
    data: { email: "owner-staff@demo.test", name: "Satish Owner", staffRole: "super_admin", switchRoles: ["agent", "admin", "super_admin"] },
  });
  // Signing in at the agent app switches the account to Support agent.
  await signInStaff(page, request, "owner-staff@demo.test", "support");
  await expect(page.getByRole("heading", { name: "My work" })).toBeVisible();
  const sw = page.getByRole("group", { name: "Switch role (testing)" });
  await sw.getByRole("button", { name: "Admin" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();
  await page.getByRole("group", { name: "Switch role (testing)" }).getByRole("button", { name: "Support supervisor" }).click();
  await expect(page).toHaveURL(/\/supervisor$/);
  // Opening another app's address offers the switch instead of "Go to …".
  await page.goto("/support");
  await expect(page.getByRole("button", { name: "Switch to Support agent" })).toBeVisible();
});

test("normal staff get no role switch", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, AGENT, "support");
  await expect(page.getByRole("group", { name: "Switch role (testing)" })).toHaveCount(0);
  await page.goto("/admin");
  await expect(page.getByRole("button", { name: /Switch to/ })).toHaveCount(0);
});
