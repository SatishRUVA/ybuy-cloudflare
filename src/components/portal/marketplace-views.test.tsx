// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  AdminDashboardStats,
  AuctionsView,
  BookingsView,
  ListingsView,
  OwnersView,
  UsersView,
} from "./marketplace-views";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

const stats = {
  range: "today",
  users: 15,
  activeRenters: 8,
  activeOwners: 4,
  liveListings: 12,
  pendingReviews: 3,
  activeBookings: 6,
  completedBookings: 20,
  cancelledBookings: 2,
  liveAuctions: 5,
  openDisputes: 1,
  openTickets: 7,
  gmvCents: 100000,
  revenueCents: 12000,
  refundsCents: 3000,
  paymentFailures: 1,
};

const rows = {
  "staff_users": {
    items: [
      {
        id: "u1",
        name: "Maya Chen",
        emailMasked: "m***@example.com",
        phoneMasked: "+1 415 *** 2044",
        status: "active",
        role: "renter",
        bookings: 4,
        listings: 0,
        spentCents: 12000,
        createdAt: "2026-01-05T10:00:00.000Z",
        profileRoute: "/admin/customers/u1",
      },
    ],
  },
  "staff_owners": {
    items: [
      {
        id: "o1",
        name: "Sam Owner",
        emailMasked: "s***@example.com",
        payoutStatus: "setup_required",
        heldCents: 8000,
        listings: 3,
        rentals: 9,
        earningsCents: 40000,
        feesCents: 4000,
        cancellations: 1,
        profileRoute: "/admin/customers/o1",
      },
    ],
  },
  "staff_listings": {
    items: [
      {
        id: "l1",
        publicCode: "LS-ABC234",
        title: "Party tent",
        ownerName: "Sam Owner",
        status: "pending_review",
        priceCents: 7500,
        reviewValueCents: 30000,
        itemValueCents: 25000,
        createdAt: "2026-11-29T10:00:00.000Z",
        reason: "New listing",
      },
    ],
  },
  "staff_bookings": {
    items: [
      {
        id: "b1",
        publicCode: "BK-7K4Q2M",
        renterName: "Maya Chen",
        ownerName: "Sam Owner",
        listingTitle: "Party tent",
        status: "active",
        totalCents: 8500,
        holdCents: 6000,
        startDate: "2026-12-04T10:00:00.000Z",
        termsVersion: "v3",
      },
    ],
  },
  "staff_auctions": {
    items: [
      {
        id: "a1",
        publicCode: "AU-9Q2W3R",
        listingTitle: "Vintage bike",
        status: "live",
        floorCents: 10000,
        capCents: 50000,
        currentBidCents: 15000,
        bids: 4,
        endsAt: "2026-12-02T10:00:00.000Z",
        ruleVersion: "v2",
      },
    ],
  },
} as const;

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "admin_daily_stats") return { data: stats, error: null };
    if (fn in rows) return { data: rows[fn as keyof typeof rows], error: null };
    if (fn.endsWith("_action")) return { data: { ok: true }, error: null };
    return { data: {}, error: null };
  });
});

function pickReason(label: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Reason code" }));
  fireEvent.click(screen.getByRole("option", { name: label }));
}

it("loads range-scoped stats and links each card to a filtered module", async () => {
  render(<AdminDashboardStats />);
  expect(await screen.findByText("15")).toBeTruthy();
  expect(screen.getByRole("link", { name: /Pending reviews/ }).getAttribute("href")).toBe(
    "/admin/listings?status=pending_review",
  );

  fireEvent.click(screen.getByRole("combobox", { name: "Stats range" }));
  fireEvent.click(screen.getByRole("option", { name: "7 days" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("admin_daily_stats", { p_range: "7d" }));
});

it("opens a user row and links to the customer profile", async () => {
  render(<UsersView />);
  fireEvent.click(await screen.findByText("Maya Chen"));
  expect(screen.getByRole("link", { name: "Open profile" }).getAttribute("href")).toBe(
    "/admin/customers/u1",
  );
});

it("approves a listing with a reason code and note", async () => {
  render(<ListingsView />);
  fireEvent.click(await screen.findByText("Party tent"));
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  pickReason("Meets listing rules");
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
    target: { value: "Reviewed photos" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm approve" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_listing_action", {
      p_listing: "l1",
      p_action: "approve",
      p_reason: "Reviewed photos",
      p_code: "meets_rules",
    }),
  );
});

it("moves a booking pickup with a JSON payload", async () => {
  render(<BookingsView />);
  fireEvent.click(await screen.findByText("BK-7K4Q2M"));
  fireEvent.change(screen.getByLabelText("New pickup time"), {
    target: { value: "2026-12-05T10:30" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "New pickup location" }), {
    target: { value: "Front desk" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Move pickup" }));
  pickReason("Handoff problem");
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
    target: { value: "Owner asked" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm move_pickup" }));

  await waitFor(() => {
    const call = rpc.mock.calls.find(([fn]) => fn === "staff_booking_action");
    expect(call?.[1]).toMatchObject({ p_booking: "b1", p_action: "move_pickup", p_code: "handoff" });
    const payload = (call?.[1] as { p_payload: { pickupAt: string; location: string } }).p_payload;
    expect(payload.pickupAt).toContain("2026-12-05");
    expect(payload.location).toBe("Front desk");
  });
});

it("sends an owner payout reminder with the code inside the reason", async () => {
  render(<OwnersView />);
  fireEvent.click(await screen.findByText("Sam Owner"));
  fireEvent.click(screen.getByRole("button", { name: "Payout reminder" }));
  pickReason("Payout setup");
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
    target: { value: "Setup link expired" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm payout_reminder" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_owner_action", {
      p_owner: "o1",
      p_action: "payout_reminder",
      p_reason: "payout_setup: Setup link expired",
    }),
  );
});

it("pauses an auction with a reason code and note", async () => {
  render(<AuctionsView />);
  fireEvent.click(await screen.findByText("Vintage bike"));
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  pickReason("Rule breach");
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
    target: { value: "Reported bidder" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Confirm pause" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_auction_action", {
      p_auction: "a1",
      p_action: "pause",
      p_reason: "Reported bidder",
      p_code: "rule_breach",
    }),
  );
});
