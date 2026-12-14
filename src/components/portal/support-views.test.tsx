// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ReviewsView, SupportInboxView } from "./support-views";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

const inboxItem = {
  id: "t1",
  publicCode: "SP-ABC123",
  subject: "Where is my refund?",
  customerName: "Maya Lee",
  emailMasked: "m***@example.com",
  status: "open",
  priority: "high",
  tags: ["Payments", "Booking"],
  assignee: null,
  waitingSince: "2026-11-30T09:00:00.000Z",
  createdAt: "2026-11-30T08:00:00.000Z",
};

const detail = {
  ticket: {
    id: "t1",
    publicCode: "SP-ABC123",
    subject: "Where is my refund?",
    status: "open",
    priority: "high",
    tags: ["Payments", "Booking"],
    assignee: null,
    customerId: "u2",
  },
  messages: [
    {
      id: "m1",
      at: "2026-11-30T08:05:00.000Z",
      author: "Maya Lee",
      channel: "email",
      body: "The refund has not arrived.",
    },
    {
      id: "m2",
      at: "2026-11-30T08:30:00.000Z",
      author: "Sam (staff)",
      channel: "internal",
      body: "Stripe confirms the refund is pending.",
    },
  ],
  customer: {
    id: "u2",
    name: "Maya Lee",
    status: "active",
    riskFlags: ["repeat_refunds"],
    recentBookings: [
      { id: "b1", publicCode: "BK-7K4Q2M", title: "Party tent", status: "completed" },
    ],
    moneySummary: "$120 refunded, no balance due",
    otherTickets: 2,
    profileRoute: "/admin/customers/u2",
  },
  savedReplies: [],
};

const review = {
  id: "r1",
  bookingCode: "BK-9K2Q7M",
  listingTitle: "Party tent",
  authorName: "Jordan Price",
  subjectName: "Ana Ruiz",
  subjectRole: "owner",
  rating: 2,
  body: "Call me at 555-0100 to fix this.",
  createdAt: "2026-11-30T10:00:00.000Z",
  hidden: false,
  reports: 1,
  flags: ["contact_details"],
};

const savedReply = {
  id: "sr1",
  title: "Refund follow-up",
  body: "Hi Maya, your refund is on its way.",
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "staff_support_inbox") {
      return {
        data: {
          items: [inboxItem],
          metrics: {
            open: 4,
            overdue: 1,
            avgFirstReplyMins: 42,
            solvedFirstTime: 0.8,
            satisfaction: 0.9,
          },
        },
        error: null,
      };
    }
    if (fn === "staff_me") return { data: { userId: "s1", role: "super_admin" }, error: null };
    if (fn === "staff_ticket_detail") return { data: detail, error: null };
    if (fn === "staff_saved_replies") return { data: { items: [savedReply] }, error: null };
    if (fn === "staff_ticket_action") return { data: { ok: true }, error: null };
    if (fn === "staff_callback_queue") return { data: { items: [] }, error: null };
    if (fn === "staff_saved_reply_upsert") return { data: { ok: true, id: "sr2" }, error: null };
    if (fn === "staff_reviews") return { data: { items: [review] }, error: null };
    if (fn === "staff_review_action") return { data: { ok: true }, error: null };
    return { data: {}, error: null };
  });
});

it("loads metrics and filters server-side", async () => {
  render(<SupportInboxView />);
  expect(await screen.findByText("SP-ABC123")).toBeTruthy();
  expect(screen.getByText("4")).toBeTruthy();
  expect(screen.getByText("42 min")).toBeTruthy();
  expect(screen.getByText("80%")).toBeTruthy();
  expect(screen.getByText("90%")).toBeTruthy();

  fireEvent.click(screen.getByRole("combobox", { name: "Filter tickets" }));
  fireEvent.click(await screen.findByRole("option", { name: "Waiting on customer" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_support_inbox", { p_filter: "waiting" }),
  );
});

it("replies with a saved reply", async () => {
  render(<SupportInboxView />);
  await screen.findByText("SP-ABC123");
  fireEvent.click(await screen.findByRole("button", { name: /SP-ABC123/ }));
  const conversation = await screen.findByRole("region", { name: "Conversation" });
  expect(await within(conversation).findByText("The refund has not arrived.")).toBeTruthy();
  expect(within(conversation).getAllByText("Email").length).toBeGreaterThan(0);
  expect(within(conversation).getByText("Internal note")).toBeTruthy();

  fireEvent.click(within(conversation).getByRole("combobox", { name: "Saved replies" }));
  fireEvent.click(await screen.findByRole("option", { name: "Refund follow-up" }));
  const composer = within(conversation).getByRole("textbox", { name: "Reply body" });
  expect((composer as HTMLTextAreaElement).value).toBe(savedReply.body);

  fireEvent.click(within(conversation).getByRole("button", { name: "Send reply" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_ticket_action", {
      p_ticket: "t1",
      p_action: "reply",
      p_reason: "",
      p_code: "",
      p_payload: { body: savedReply.body, channel: "email" },
    }),
  );
});

it("shows overdue callbacks and audits a reveal before recording no answer", async () => {
  const previous = rpc.getMockImplementation();
  rpc.mockImplementation(async (fn: string, args: unknown) => {
    if (fn === "staff_callback_queue") return { data: { items: [{
      id: "cb1", publicCode: "SP-234567", topic: "Booking", customerName: "Maya",
      start: "2026-12-01T20:00:00Z", end: "2026-12-01T22:00:00Z", overdue: true,
    }] }, error: null };
    if (fn === "staff_callback_reveal") return { data: { ok: true, phone: "+14025554821" }, error: null };
    if (fn === "staff_callback_action") return { data: { ok: true }, error: null };
    return previous?.(fn, args);
  });
  render(<SupportInboxView />);
  fireEvent.click(await screen.findByRole("button", { name: "Reveal number" }));
  expect(screen.getAllByText("Overdue").length).toBeGreaterThan(1);
  const dialog = await screen.findByRole("dialog", { name: "Reveal callback number" });
  fireEvent.click(within(dialog).getByRole("combobox", { name: "Reason code" }));
  fireEvent.click(await screen.findByRole("option", { name: "Calling the customer" }));
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Note" }), { target: { value: "Calling as requested" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm" }));
  expect(await screen.findByRole("link", { name: "+14025554821" })).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith("staff_callback_reveal", { p_ticket: "cb1", p_reason: "Calling as requested", p_code: "callback" });
});

it("records a callback with no answer", async () => {
  const previous = rpc.getMockImplementation();
  rpc.mockImplementation(async (fn: string, args: unknown) => {
    if (fn === "staff_callback_queue") return { data: { items: [{
      id: "cb1", publicCode: "SP-234567", topic: "Booking", customerName: "Maya",
      start: "2026-12-01T20:00:00Z", end: "2026-12-01T22:00:00Z", overdue: true,
    }] }, error: null };
    if (fn === "staff_callback_action") return { data: { ok: true }, error: null };
    return previous?.(fn, args);
  });
  render(<SupportInboxView />);
  fireEvent.click(await screen.findByRole("button", { name: "No answer" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_callback_action", { p_ticket: "cb1", p_action: "no_answer" }),
  );
});

it("assigns, resolves with a cause and shows the customer panel", async () => {
  render(<SupportInboxView />);
  fireEvent.click(await screen.findByRole("button", { name: /SP-ABC123/ }));
  const conversation = await screen.findByRole("region", { name: "Conversation" });

  fireEvent.click(within(conversation).getByRole("button", { name: "Assign to me" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_ticket_action", {
      p_ticket: "t1",
      p_action: "assign",
      p_reason: "",
      p_code: "",
      p_payload: {},
    }),
  );

  fireEvent.click(within(conversation).getByRole("button", { name: "Resolve" }));
  const resolveDialog = await screen.findByRole("dialog", { name: "Resolve ticket" });
  fireEvent.click(within(resolveDialog).getByRole("combobox", { name: "Cause" }));
  fireEvent.click(await screen.findByRole("option", { name: "Answered" }));
  fireEvent.change(within(resolveDialog).getByRole("textbox", { name: "Note" }), {
    target: { value: "Explained refund timing" },
  });
  fireEvent.click(within(resolveDialog).getByRole("button", { name: "Resolve & send survey" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_ticket_action", {
      p_ticket: "t1",
      p_action: "resolve",
      p_reason: "Explained refund timing",
      p_code: "answered",
      p_payload: { cause: "answered" },
    }),
  );

  const customer = await screen.findByRole("complementary", { name: "Customer details" });
  expect(within(customer).getByText("repeat refunds")).toBeTruthy();
  expect(within(customer).getByText("BK-7K4Q2M")).toBeTruthy();
  expect(within(customer).getByRole("link", { name: "Open full customer profile" }).getAttribute("href")).toBe(
    "/admin/customers/u2",
  );
});

it("lets a super admin add a saved reply", async () => {
  render(<SupportInboxView />);
  fireEvent.click(await screen.findByRole("button", { name: /SP-ABC123/ }));
  const conversation = await screen.findByRole("region", { name: "Conversation" });
  fireEvent.click(within(conversation).getByRole("button", { name: "Manage saved replies" }));
  fireEvent.change(within(conversation).getByRole("textbox", { name: "Saved reply title" }), {
    target: { value: "Delivery delay" },
  });
  fireEvent.change(within(conversation).getByRole("textbox", { name: "Saved reply body" }), {
    target: { value: "Your delivery is running late." },
  });
  fireEvent.click(within(conversation).getByRole("button", { name: "Save reply" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_saved_reply_upsert", {
      p_id: null,
      p_title: "Delivery delay",
      p_body: "Your delivery is running late.",
    }),
  );
});

it("filters reviews and hides a review with a reason code", async () => {
  render(<ReviewsView />);
  expect(await screen.findByText("BK-9K2Q7M")).toBeTruthy();

  fireEvent.click(screen.getByRole("combobox", { name: "Filter reviews" }));
  fireEvent.click(await screen.findByRole("option", { name: "Reported" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("staff_reviews", { p_filter: "reported" }));

  fireEvent.click(await screen.findByText("BK-9K2Q7M"));
  const details = await screen.findByRole("dialog", { name: /BK-9K2Q7M/ });
  expect(within(details).getByText("Call me at 555-0100 to fix this.")).toBeTruthy();

  fireEvent.click(within(details).getByRole("button", { name: "Hide review" }));
  const reasonDialog = await screen.findByRole("dialog", { name: "Hide review" });
  fireEvent.click(within(reasonDialog).getByRole("combobox", { name: "Reason code" }));
  fireEvent.click(await screen.findByRole("option", { name: "Contact details in text" }));
  fireEvent.change(within(reasonDialog).getByRole("textbox", { name: "Note" }), {
    target: { value: "Phone number in review body" },
  });
  fireEvent.click(within(reasonDialog).getByRole("button", { name: "Hide review" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_review_action", {
      p_review: "r1",
      p_action: "hide",
      p_reason: "Phone number in review body",
      p_code: "contact_details",
    }),
  );
});
