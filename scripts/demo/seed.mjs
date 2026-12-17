// Seeds the e2e mock Supabase with demo data. Demo only: the data lives in the mock's memory.
// Run by `pnpm demo` after the mock is healthy; can also be run alone: node scripts/demo/seed.mjs
import { pathToFileURL } from "node:url";

const MOCK = `http://127.0.0.1:${process.env.MOCK_SUPABASE_PORT ?? 55321}`;
export const DEMO_RENTER = { email: "renter@demo.test", name: "Riley Renter" };
export const DEMO_OWNER = { email: "owner@demo.test", name: "Olivia Owner" };
export const DEMO_AGENT = { email: "agent@demo.test", name: "Priya Shah", staffRole: "agent", team: "support" };
export const DEMO_ADMIN = { email: "admin@demo.test", name: "Avery Admin", staffRole: "admin" };
export const DEMO_SUPER_ADMIN = {
  email: "superadmin@demo.test",
  name: "Sam Super Admin",
  staffRole: "super_admin",
};

const lid = (n) => `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const uid = (n) => `70000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const at = (offsetMin) => new Date(Date.now() + offsetMin * 60_000).toISOString();
const post = async (path, data) => {
  const res = await fetch(`${MOCK}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data ?? {}),
  });
  if (!res.ok) throw new Error(`demo seed: ${path} -> ${res.status} ${await res.text()}`);
  return res.json();
};

export async function seed() {
  await post("/__mock/reset");
  const { id: renterId } = await post("/__mock/seed-user", { ...DEMO_RENTER, onboarded: true });
  const { id: ownerId } = await post("/__mock/seed-user", {
    ...DEMO_OWNER,
    onboarded: true,
    owner: true,
  });
  // Staff are separate from customer accounts and skip customer onboarding.
  const { id: agentId } = await post("/__mock/seed-user", { ...DEMO_AGENT, refundLimitCents: 20000 });
  const { id: adminId } = await post("/__mock/seed-user", {
    ...DEMO_ADMIN,
    refundLimitCents: 5000,
    refundDailyLimitCents: 20000,
  });
  const { id: superId } = await post("/__mock/seed-user", {
    ...DEMO_SUPER_ADMIN,
    refundLimitCents: 100000,
    refundDailyLimitCents: 500000,
  });

  // Owner: listings in several states (the search catalog's listings stay bookable by the renter).
  // Olivia has not set up payouts: her listings are live anyway and earnings wait (banner on /owner).
  const ownerListings = [
    ["Cordless drill", "published", {}],
    ["Two person kayak", "published", {}],
    ["Folding tables", "published", {}],
    ["Lawn aerator", "published", { opensOn: day(30), closesOn: day(59) }], // opens next month
    ["Old canoe", "closed", { opensOn: day(-40), closesOn: day(-11) }], // window ended: Reopen
    ["Camping tent", "draft", { complete: false }],
    ["Paused ladder", "paused", {}],
  ];
  for (const [title, status, extra] of ownerListings) {
    await post("/__mock/owner-listing", { ownerId, title, status, payouts: false, valueCents: 20000, ...extra });
  }
  await post("/__mock/earnings", {
    userId: ownerId,
    summary: {
      pendingCents: 0, scheduledCents: 0, nextEligibleAt: null, accruingCents: 17670, onHoldCents: 0,
      paidCents: 0, paidLast30Cents: 0, deductionsCents: 0, payoutsEnabled: false, cancelReview: false,
    },
  });

  // One live auction on the kayak (bidding enabled), with a rival bid already placed.
  const { id: auctionId } = await post("/__mock/auction", {
    listingId: lid(6),
    startingPriceCents: 2000,
    floorCents: 2000,
    capCents: 5850, // Book now: 130% of the $45 daily price
    endsIn: 3 * 86_400,
  });
  await post("/__mock/auction/bid", { auctionId, amountCents: 2500 });

  // Renter bookings in different states. The pending one is real, so "Continue to payment" works.
  const { id: pendingId } = await post("/__mock/demo/pending-booking", {
    renterId,
    listingId: lid(1),
    startDate: day(10),
    endDate: day(12),
  });
  const base = (id, listing, title, over) => ({
    id,
    listingId: lid(listing),
    listingTitle: title,
    photoPath: null,
    status: "confirmed",
    startDate: day(14),
    endDate: day(16),
    quantity: 1,
    handoff: "pickup",
    windows: [],
    totalCents: 5890,
    expiresAt: null,
    paymentStatus: "paid",
    isAuction: false,
    nextAction: "prepare_handoff",
    tab: "upcoming",
    ...over,
  });
  const bookings = [
    base(uid(1), 9, "Folding tables"),
    base(pendingId, 1, "Cordless drill", {
      status: "pending_payment",
      paymentStatus: "unpaid",
      nextAction: "continue_payment",
      expiresAt: at(7 * 24 * 60),
      startDate: day(10),
      endDate: day(12),
    }),
    base(uid(3), 7, "Pop-up canopy", {
      tab: "active",
      startDate: day(-1),
      endDate: day(1),
      nextAction: "return_item",
    }),
    base(uid(4), 4, "Extension ladder", {
      tab: "past",
      startDate: day(-20),
      endDate: day(-18),
      nextAction: "none",
    }),
    base(uid(5), 5, "Camping tent", {
      tab: "past",
      status: "cancelled",
      startDate: day(-9),
      endDate: day(-7),
      nextAction: "none",
    }),
  ];
  const breakdown = {
    rentalCents: 5000,
    discountCents: 0,
    serviceFeeCents: 500,
    deliveryCents: 0,
    installationCents: 0,
    protectionCents: 0,
    taxCents: 390,
    totalCents: 5890,
  };
  const details = Object.fromEntries(
    bookings.map((b) => {
      const paid = b.paymentStatus === "paid";
      return [
        b.id,
        {
          ...b,
          ownerName: "Olivia O.",
          confirmedAt: at(-60),
          breakdown,
          holdCents: 1500,
          extras: { protection: false, installation: false, deliveryType: null },
          pickup: {
            area: "Near Memorial Park",
            addressVisible: paid,
            address: paid
              ? { street: "742 Evergreen Terrace", unit: null, city: "Omaha", region: "NE", postalCode: "68132" }
              : null,
          },
          deliveryAddress: null,
        },
      ];
    }),
  );
  await post("/__mock/dashboard", {
    userId: renterId,
    bookings,
    details,
    saved: [
      { listingId: lid(2), title: "Pressure washer", area: "Benson", photoPath: null, dailyRateCents: 4000, savedAt: at(-300) },
      { listingId: lid(10), title: "Bounce house", area: "West Omaha", photoPath: null, dailyRateCents: 12000, savedAt: at(-200) },
    ],
    bids: [
      {
        auctionId,
        listingId: lid(6),
        listingTitle: "Two person kayak",
        photoPath: null,
        state: "outbid",
        paymentDue: false,
        offerExpiresAt: null,
        myBestCents: 2200,
        highestCents: 2500,
        endsAt: at(3 * 24 * 60),
      },
    ],
    badges: { renting: 1, owning: 2 },
  });
  await post("/__mock/dashboard", {
    userId: ownerId,
    pendingEarningsCents: 17670,
    ownerBookings: [
      { id: uid(1), listingId: lid(9), listingTitle: "Folding tables", renterName: "Riley R.", status: "confirmed", startDate: day(14), endDate: day(16), quantity: 1, handoff: "pickup", windows: [] },
      { id: uid(20), listingId: lid(1), listingTitle: "Cordless drill", renterName: "Sam T.", status: "confirmed", startDate: day(3), endDate: day(5), quantity: 1, handoff: "pickup", windows: [] },
    ],
    ownerAuctions: [
      { auctionId, listingId: lid(6), listingTitle: "Two person kayak", phase: "live", startingPriceCents: 2000, currentBidCents: 2500, bidCount: 1, startsAt: at(-60), endsAt: at(3 * 24 * 60) },
    ],
    badges: { renting: 0, owning: 2 },
  });

  // Messages and notifications (the mock keeps one shared set, shown to whoever is signed in).
  await post("/__mock/messaging", {
    bookingId: uid(1),
    thread: {
      unread: 1,
      otherName: "Olivia",
      listingTitle: "Folding tables",
      messages: [
        { id: 1, body: "Hi! The tables are ready whenever you are.", redacted: false, createdAt: at(-90), mine: false, role: "owner", senderName: "Olivia" },
        { id: 2, body: "Great, I will pick them up Saturday morning.", redacted: false, createdAt: at(-60), mine: true, role: "renter", senderName: "You" },
        { id: 3, body: "Perfect. They are in the garage.", redacted: false, createdAt: at(-30), mine: false, role: "owner", senderName: "Olivia" },
      ],
    },
  });
  const note = (id, type, title, body, listingTitle, readAt = null) => ({
    id,
    type,
    bookingId: uid(1),
    title,
    body,
    listingTitle,
    readAt,
    createdAt: at(-id * 20),
  });
  await post("/__mock/notifications", {
    items: [
      note(1, "booking_update", "Booking confirmed", "Your Folding tables booking is confirmed.", "Folding tables"),
      note(2, "booking_update", "Ready for handoff", "Open the booking to see pickup details.", "Folding tables"),
      note(3, "auction_outbid", "You were outbid", "Another bidder is ahead on the Two person kayak.", "Two person kayak"),
      note(4, "booking_update", "Payment received", "Thanks, your payment went through.", "Extension ladder", at(-600)),
    ],
    prefs: [
      { type: "no_show", label: "No-show outcomes", description: "A handoff was marked as missed.", critical: true, inApp: true, email: true },
      { type: "booking_update", label: "Booking updates", description: "Confirmed, ready, completed.", critical: false, inApp: true, email: false },
      { type: "auction_outbid", label: "Auction updates", description: "Outbid and won.", critical: false, inApp: true, email: false },
    ],
  });
  // Phase 13: staff portals. One support ticket, one open dispute and one approval make every
  // module show real work instead of empty states. Codes are snapshot data, never renumbered.
  await post("/__mock/portal", {
    tickets: [
      {
        id: "ticket-1", publicCode: "SP-7K4Q2M", subject: "Where is my pickup address?",
        customer: "Riley R.", customerId: renterId, emailMasked: "r***@demo.test",
        status: "open", priority: "normal", tags: ["Handoff"], assignee: null,
        message: "I cannot see the pickup address on my booking.", waitingSince: at(-90),
      },
      {
        id: "ticket-2", publicCode: "SP-8N5T1P", subject: "Refund still pending",
        customer: "Olivia O.", customerId: ownerId, emailMasked: "o***@demo.test",
        status: "overdue", priority: "high", tags: ["Money"], assignee: adminId,
        message: "The refund has not arrived after five business days.", waitingSince: at(-3000),
      },
      // Staff apps: one case each for the agent's My work, a call back and a dispute.
      {
        id: "11111111-0000-4000-8000-000000003311", publicCode: "CB-3311", caseType: "callback", kind: "callback",
        category: "Booking", channel: "help_chat", subject: "Call back: can’t change pickup time", customer: "Riley R.",
        customerId: renterId, customerSide: "renter", queue: "callbacks", stage: "new", assignee: agentId,
        message: "I need to move pickup from 3 PM to 6 PM but the app won’t let me.",
      },
      {
        id: "11111111-0000-4000-8000-000000001187", publicCode: "DSP-1187", caseType: "dispute", category: "Damage",
        subject: "Drill chuck slips after rental", customer: "Olivia O.", customerId: ownerId, customerSide: "owner",
        priority: "high", queue: "disputes", stage: "open", assignee: agentId, amountCents: 2500,
        otherParty: { name: "Riley R.", side: "renter" }, bookingCode: "BK-55210",
        booking: { id: "b-55210", publicCode: "BK-55210", title: "Cordless drill", area: "S 13th St, Omaha", status: "completed",
          startDate: day(-5), endDate: day(-3), renterPaidCents: 2640, ownerGetsCents: 2112, refundedCents: 0, waiver: false,
          itemValueCents: 30000, holdCents: 15000 },
        message: "The chuck is loose and slips under load. It was fine before this rental.",
      },
      {
        id: "11111111-0000-4000-8000-000000001048", publicCode: "CS-1048", caseType: "support", category: "Account",
        subject: "How do I add a second unit?", customer: "Olivia O.", customerId: ownerId, queue: "general",
        stage: "new", assignee: null, message: "I have two projectors. Do I need two listings?",
      },
    ],
    disputes: [
      {
        id: "dispute-1", publicCode: "DP-3M9X2A", bookingId: uid(1), bookingCode: "BK-7K4Q2M",
        listingTitle: "Folding tables", subject: "Item not as described", stage: "open",
        openedBy: renterId, openedByName: "Riley R.", requestedCents: 5000,
        message: "One of the tables was missing a leg when I picked it up.",
      },
    ],
    rewards: [
      { userId: renterId, name: "Riley R.", emailMasked: "r***@demo.test", points: 750, referrals: 2 },
      { userId: ownerId, name: "Olivia O.", emailMasked: "o***@demo.test", points: 1250, referrals: 3 },
    ],
    approvals: [
      {
        id: "approval-1", kind: "refund", status: "pending", amountCents: 15000,
        entityId: uid(1), reason: "Refund above the admin limit.", createdAt: at(-45),
      },
    ],
    config: { pointsPerDollar: 1, centPerPoint: 1, serviceFeeBps: 1200 },
  });
  return { renterId, ownerId, auctionId, adminId, superId };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  seed().then(
    () => console.log("Demo data seeded."),
    (e) => (console.error(e.message), process.exit(1)),
  );
}
