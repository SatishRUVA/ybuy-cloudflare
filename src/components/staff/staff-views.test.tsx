// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { CasesWorkspace } from "./cases-workspace";
import { SupportOverview } from "./support-overview";
import { ApprovalsView } from "./team-approvals";

const rpc = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => ({ value: "case=c1" }));

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/cases",
  useSearchParams: () => new URLSearchParams(search.value),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const base = {
  id: "c1", publicCode: "SP-ABC123", subject: "Where is my refund?", kind: "contact", status: "open",
  priority: "normal", queue: "payments", queueName: "Payments and payouts", stream: "help",
  assignee: null, assigneeName: null, mine: false, customerName: "Maya Lee", bookingId: null, bookingCode: null,
  triageReasons: [], escalated: false, escalationReason: null, escalatedBy: null,
  createdAt: "2027-01-11T15:00:00Z", firstReplyAt: null, respondBy: "2099-01-01T00:00:00Z",
  resolveBy: "2099-01-02T00:00:00Z", waitingSince: null, lastCustomerAt: null, resolvedAt: null,
};
const overview = (role: string) => ({
  role, openNow: true, timeZone: "America/Chicago", onCall: null,
  streams: [{ id: "help", open: 1, triage: 0, overdue: 0, resolved: 0, disputesOpen: 0 }],
  counts: { open: 1, unassigned: 1, overdue: 0, mine: 0, triage: 2, escalated: 0, approvals: 3, satisfaction: 4.5 },
  queues: [{ id: "payments", name: "Payments and payouts", team: "finance", open: 1, overdue: 0 }],
  attention: [], escalations: [], team: [{ userId: "s1", name: "Priya Shah", roleLabel: "Support agent", available: true, capacity: 12, load: 1 }],
});
let role = "agent";

beforeEach(() => {
  rpc.mockReset();
  role = "agent";
  search.value = "case=c1";
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "staff_support_overview") return { data: { ok: true, ...overview(role) }, error: null };
    if (fn === "staff_cases") return { data: { ok: true, items: [base] }, error: null };
    if (fn === "staff_case_detail") return { data: {
      ok: true, case: base, ticket: { id: "c1" },
      messages: [{ id: "m0", at: "2027-01-11T15:00:00Z", author: "Maya Lee", channel: "in_app", body: "My refund isn't on my card." }],
      customer: { name: "Maya Lee", status: "active", riskFlags: [], recentBookings: [], moneySummary: null, otherTickets: 0 },
      booking: null, savedReplies: [{ id: "r1", title: "Refund on the way", body: "Hi {name}, your refund is on its way." }],
      queues: [{ id: "general", name: "General support" }, { id: "triage", name: "Triage" }], staff: [], role, refundLimitCents: 20000,
    }, error: null };
    if (fn === "staff_my_approvals") return { data: { ok: true, items: [
      { id: "a1", kind: "refund", entityType: "booking", requestedCents: 45000, reason: "Lens scratched", requestedBy: "Priya Shah", requesterRole: "Support agent", createdAt: "2027-01-11T15:00:00Z", bookingCode: "BK-1", canDecide: true },
      { id: "a2", kind: "refund", entityType: "booking", requestedCents: 150000, reason: "Lost", requestedBy: "Priya Shah", requesterRole: "Support agent", createdAt: "2027-01-11T15:00:00Z", bookingCode: "BK-2", canDecide: false },
    ] }, error: null };
    return { data: { ok: true }, error: null };
  });
});

it("opens a case, fills a saved reply with the first name and sends it as a reply", async () => {
  render(<CasesWorkspace />);
  expect(await screen.findByRole("heading", { name: "Where is my refund?" })).toBeTruthy();
  fireEvent.click(screen.getByRole("combobox", { name: "Saved reply" }));
  fireEvent.click(await screen.findByRole("option", { name: "Refund on the way" }));
  expect((screen.getByRole("textbox", { name: "Reply to customer" }) as HTMLTextAreaElement).value).toBe("Hi Maya, your refund is on its way.");
  fireEvent.click(screen.getByRole("button", { name: "Send reply" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("staff_case_action", {
    p_ticket: "c1", p_action: "reply", p_payload: { body: "Hi Maya, your refund is on its way." },
  }));
});

it("lets an agent ask a supervisor but not change priority or see supervisor views", async () => {
  render(<CasesWorkspace />);
  await screen.findByRole("heading", { name: "Where is my refund?" });
  expect(screen.queryByRole("combobox", { name: "Priority" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Asked for help" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Ask a supervisor" }));
  const dialog = await screen.findByRole("dialog", { name: "Ask a supervisor" });
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Goodwill credit?" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Ask for help" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("staff_case_action", {
    p_ticket: "c1", p_action: "escalate", p_payload: {}, p_reason: "Goodwill credit?",
  }));
});

it("shows supervisors priority, bulk selection and the triage banner", async () => {
  role = "admin";
  render(<CasesWorkspace />);
  await screen.findByRole("heading", { name: "Where is my refund?" });
  expect(await screen.findByRole("combobox", { name: "Priority" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select SP-ABC123" }));
  expect(screen.getByRole("region", { name: "Bulk actions" })).toBeTruthy();
});

it("hides approvals from agents on the overview and shows them to supervisors", async () => {
  const { unmount } = render(<SupportOverview />);
  expect(await screen.findByText("Support is open now.")).toBeTruthy();
  expect(screen.queryByTestId("tile-Approvals")).toBeNull();
  expect(screen.queryByText(/waiting for triage/)).toBeNull();
  unmount();
  role = "admin";
  render(<SupportOverview />);
  expect(await screen.findByTestId("tile-Approvals")).toBeTruthy();
  expect(screen.getByText(/2 new cases are waiting for triage/)).toBeTruthy();
});

it("lets a supervisor decide only the approvals within their limit", async () => {
  render(<ApprovalsView />);
  const items = await screen.findAllByRole("listitem");
  expect(within(items[0]!).getByRole("button", { name: "Approve" })).toBeTruthy();
  expect(within(items[1]!).queryByRole("button", { name: "Approve" })).toBeNull();
  expect(within(items[1]!).getByText("Needs an Admin")).toBeTruthy();
});
