import { expect, test, type APIRequestContext } from "@playwright/test";
import { expectNoA11yViolations } from "./a11y";
import { MOCK, resetMock, signInStaff, signInWithEmailCode, waitForHeader } from "./helpers";

// Staff apps against the mock: agent and supervisor views, the customer thread and Admin routing.
// Roles, routing and money rules are covered by supabase/tests/staff-roles-queues.test.ts.

const AGENT = "agent@demo.test";
const SUPERVISOR = "supervisor@demo.test";
const ADMIN = "superadmin@demo.test";
const RENTER = "renter@demo.test";
const CASE = "7c1a0000-0000-4000-8000-000000000001";
const TRIAGE = "7c1a0000-0000-4000-8000-000000000002";

async function seed(request: APIRequestContext) {
  const renter = await request.post(`${MOCK}/__mock/seed-user`, { data: { email: RENTER, name: "Riley Renter", onboarded: true } });
  const { id: renterId } = (await renter.json()) as { id: string };
  await request.post(`${MOCK}/__mock/seed-user`, { data: { email: AGENT, name: "Priya Shah", staffRole: "agent", refundLimitCents: 20000 } });
  await request.post(`${MOCK}/__mock/seed-user`, { data: { email: SUPERVISOR, name: "Ana Torres", staffRole: "admin", refundLimitCents: 100000 } });
  await request.post(`${MOCK}/__mock/portal`, {
    data: {
      tickets: [
        { id: CASE, publicCode: "SP-7K4Q2M", subject: "Can I move my pickup time?", customer: "Riley Renter", customerId: renterId,
          status: "open", priority: "normal", queue: "general", message: "I need to pick up at 6 instead of 3." },
        { id: TRIAGE, publicCode: "SP-9X2M4A", subject: "Owner wants full value", customer: "Riley Renter", customerId: renterId,
          status: "open", priority: "normal", queue: "triage", triageReasons: ["Mentions legal action"], message: "I will call the police." },
      ],
      disputes: [],
      approvals: [{ id: "ap-1", kind: "refund", status: "pending", amountCents: 45000, reason: "Lens scratched", requestedBy: "Priya Shah", requesterRole: "Support agent" }],
    },
  });
  return renterId;
}

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test("an agent lands in support, replies to a case and asks a supervisor; triage stays hidden", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, AGENT, "admin");
  await expect(page).toHaveURL(/\/admin\/support$/);
  await expect(page.getByRole("heading", { name: "Support overview" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: /YBuy Admin sections/ }).first();
  await expect(nav.getByRole("link", { name: "Cases" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Triage" })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Approvals" })).toHaveCount(0);
  await expectNoA11yViolations(page);

  await page.goto(`/admin/cases?case=${CASE}`);
  await expect(page.getByRole("heading", { name: "Can I move my pickup time?" })).toBeVisible();
  await expect(page.getByTestId("case-list")).not.toContainText("Owner wants full value");
  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.getByText("Assigned to Priya Shah")).toBeVisible();
  await page.getByRole("textbox", { name: "Reply to customer" }).fill("Open the booking and choose Change time.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByTestId("case-thread")).toContainText("Open the booking and choose Change time.");
  await page.getByRole("button", { name: "Ask a supervisor" }).click();
  const dialog = page.getByRole("dialog", { name: "Ask a supervisor" });
  await dialog.getByRole("textbox").fill("Customer wants a goodwill credit");
  await dialog.getByRole("button", { name: "Ask for help" }).click();
  await expect(page.getByTestId("case-thread")).toContainText("Asked a supervisor: Customer wants a goodwill credit");
  await expectNoA11yViolations(page);

  await page.goto("/admin/triage");
  await expect(page.getByText("No access", { exact: true })).toBeVisible();
});

test("a supervisor triages a case, sees the escalation and approves an agent refund", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, SUPERVISOR, "admin");
  await page.goto("/admin/triage");
  await page.getByRole("link", { name: /Owner wants full value/ }).click();
  await expect(page.getByText("Why this case is in triage")).toBeVisible();
  await page.getByRole("button", { name: "Send to a team" }).click();
  const dialog = page.getByRole("dialog", { name: "Send to a team" });
  await dialog.getByRole("combobox", { name: "Queue" }).click();
  await page.getByRole("option", { name: "Disputes and claims" }).click();
  await dialog.getByRole("button", { name: "Move case" }).click();
  await expect(page.getByTestId("case-thread")).toContainText("Moved to Disputes and claims");
  await expectNoA11yViolations(page);

  await page.goto("/admin/approvals");
  const item = page.getByTestId("approvals").getByRole("listitem").first();
  await expect(item).toContainText("$450.00");
  await expect(item.getByRole("button", { name: "Approve" })).toBeVisible();
  await page.goto("/admin/team");
  await expect(page.getByRole("cell", { name: "Priya Shah" })).toBeVisible();
  await expect(page.getByRole("cell", { name: "Support agent" })).toBeVisible();
  await expectNoA11yViolations(page);
});

test("the customer reads the reply on Help and answers it", async ({ page, request }) => {
  await seed(request);
  await signInStaff(page, request, AGENT, "admin");
  await page.goto(`/admin/cases?case=${CASE}`);
  await page.getByRole("textbox", { name: "Reply to customer" }).fill("Yes, choose Change time on the booking.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByTestId("case-thread")).toContainText("Yes, choose Change time on the booking.");

  await page.context().clearCookies();
  await signInWithEmailCode(page, request, RENTER, `/help/requests/${CASE}`);
  await waitForHeader(page);
  const thread = page.getByTestId("request-thread");
  await expect(thread).toContainText("I need to pick up at 6 instead of 3.");
  await expect(thread).toContainText("Priya from YBuy support");
  await expect(thread).toContainText("Yes, choose Change time on the booking.");
  await page.getByRole("textbox", { name: "Your reply" }).fill("Thanks, that worked!");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(thread).toContainText("Thanks, that worked!");
  await expectNoA11yViolations(page);
});

test("an Admin edits routing rules and changes a staff role", async ({ page, request }) => {
  await seed(request);
  await request.post(`${MOCK}/__mock/seed-user`, { data: { email: ADMIN, name: "Satish Babu", staffRole: "super_admin" } });
  await signInStaff(page, request, ADMIN, "control");
  await page.goto("/control/routing");
  await expect(page.getByRole("heading", { name: "Queues & routing" })).toBeVisible();
  await page.getByRole("button", { name: "Add rule" }).click();
  const rules = page.getByTestId("routing-rules");
  await rules.getByRole("textbox", { name: "Rule name" }).last().fill("Tent questions");
  await rules.getByRole("textbox", { name: "Words to match" }).last().fill("tent");
  await rules.getByRole("button", { name: "Save" }).last().click();
  await expect(rules.getByRole("textbox", { name: "Rule name" })).toHaveCount(3);
  await expectNoA11yViolations(page);

  await page.goto("/control/staff");
  await expect(page.getByText("Support agent").first()).toBeVisible();
  await expect(page.getByText("Support supervisor").first()).toBeVisible();
});
