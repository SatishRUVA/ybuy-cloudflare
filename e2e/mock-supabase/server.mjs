#!/usr/bin/env node
// In-memory stand-in for the Supabase endpoints this app uses (Auth, PostgREST `profiles` + RPC,
// Storage `avatars`). Lets Playwright exercise the real @supabase/ssr code paths, including the
// server-side OAuth callback, without a Supabase project or a real Google/Facebook round-trip.
// Test-only control routes live under /__mock/*. Never used outside e2e.
import { createServer } from "node:http";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";

const PORT = Number(process.env.MOCK_SUPABASE_PORT ?? 55321);
const SERVICE_KEY = process.env.MOCK_SERVICE_ROLE_KEY ?? "mock-service-role-key";

let state;
function reset() {
  state = {
    users: new Map(), // id -> user
    profiles: new Map(), // id -> row
    sessions: new Map(), // access_token -> user id
    refresh: new Map(), // refresh_token -> user id
    codes: new Map(), // pkce auth code -> user id
    emails: [], // sent emails {to, type, token, token_hash, redirect_to, expired, used, userId}
    objects: new Map(), // "bucket/path" -> {type, bytes}
    scenario: {
      outcome: "success",
      email: "claire@example.com",
      name: "Claire Bennett",
      provider: "google",
    },
    deleted: [],
    saved: new Map(), // user id -> Set of listing ids
    searchFailures: 0, // next N search calls fail (error-state tests)
    quoteFailures: 0, // next N get_quote_inputs calls fail
    unitsAvailable: {}, // listing id -> free units override (sold-out tests)
    owned: new Set(), // listing ids the signed-in e2e user owns (own-listing tests)
    slotIds: new Map(), // "listing|date|start" -> stable uuid
    bookings: [], // rows created by create_booking
    auctions: [], // Phase 5b: auctions created by /__mock/auction
    google: { mode: "ok", calls: [] }, // Google Places stand-in
    owner: { listings: new Map(), payouts: new Map(), deleted: [], ai: { mode: "ok", calls: 0, lastBody: null } }, // Phase 6 owner wizard
    pickup: new Map(), // Phase 8a: listing id -> pickup window slots (/__mock/pickup-slots)
    handoff: new Map(), // Phase 8a: booking id -> handoff state as the renter sees it (/__mock/handoff)
    msg: { threads: new Map(), notes: [], prefs: [], reports: [] }, // Phase 8b: messaging and notifications (/__mock/messaging, /__mock/notifications)
    dash: new Map(), // Phase 7: user id -> dashboard fixtures seeded by /__mock/dashboard
    cancel: new Map(), // Phase 9b: booking id -> { quote, ownerRow, nextTier } seeded by /__mock/cancel
    earnings: new Map(), // Phase 9b: user id -> { summary, pages } seeded by /__mock/earnings
    balances: [], // Phase 9d: renter balances seeded by /__mock/balances ({ renterId, ...item, status })
    stripe: {
      sessions: new Map(), // id -> session
      customers: new Map(), // user id -> customer id
      idempotent: new Map(), // Idempotency-Key -> [status, body]
      applied: new Set(), // processed event ids
      refunds: [],
      deliveries: [], // webhook responses from the app
      deferred: [], // events held back by /__mock/stripe/defer
      defer: false,
    },
  };
}
reset();

// ---- search fixtures: 14 published listings around Omaha ----
const CENTER = { lat: 41.2565, lng: -95.9345 };
const PAGE_SIZE = 6;
const CATEGORIES = [
  { slug: "tools", name: "Tools" },
  { slug: "outdoors", name: "Outdoors" },
  { slug: "party", name: "Party" },
];
const lid = (n) => `5eed0000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// [title, rate USD, lat, lng, category, delivery, bidding, days old, area]
// Local calendar dates, like the browser and the app server on this machine (not UTC).
const daysFromNow = (n) => new Date(Date.now() + n * 86_400_000).toLocaleDateString("en-CA");
const CATALOG = [
  ["Cordless drill", 15, 41.259, -95.978, "tools", false, false, 5, "Dundee"],
  ["Pressure washer", 40, 41.3, -95.95, "tools", true, true, 3, "Benson"],
  ["Tile saw", 35, 41.263, -95.949, "tools", true, false, 8, "Midtown"],
  ["Extension ladder", 25, 41.256, -95.933, "tools", true, false, 2, "Old Market"],
  ["Camping tent", 20, 41.29, -96.24, "outdoors", false, false, 1, "Elkhorn"],
  ["Two person kayak", 45, 41.154, -95.9145, "outdoors", true, true, 10, "Bellevue"],
  ["Pop-up canopy", 18, 41.2398, -95.9715, "outdoors", true, false, 6, "Aksarben"],
  ["Camp stove kit", 12, 41.1957, -96.1136, "outdoors", false, false, 7, "Millard"],
  ["Folding tables", 30, 41.2605, -95.9561, "party", true, false, 4, "Blackstone"],
  ["Bounce house", 120, 41.2655, -96.1226, "party", true, true, 9, "West Omaha"],
  ["Karaoke machine", 35, 41.3358, -95.9506, "party", false, false, 11, "Florence"],
  ["Movie projector", 50, 41.1544, -96.042, "party", true, true, 12, "Papillion"],
  ["Drill press", 60, 40.8136, -96.7026, "tools", false, false, 2, "Lincoln"],
  ["Hedge trimmer", 22, 41.27, -95.94, "tools", false, false, 13, "Midtown"],
  ["Vintage canoe", 30, 41.25, -95.95, "outdoors", false, false, 14, "Dundee"],
].map(([title, rate, lat, lng, cat, delivery, bidding, days, area], i) => ({
  id: lid(i + 1),
  title,
  rate: rate * 100,
  lat,
  lng,
  cat,
  delivery,
  bidding,
  created: Date.now() - days * 86_400_000,
  area,
  blocked: i === 1 ? ["2027-03-10", "2027-03-12"] : null,
  units: i === 0 || i === 8 ? 3 : 1,
  // Folding tables: installation $10, 10% round-trip discount (screen 05 state).
  installationFeeCents: i === 8 ? 1000 : null,
  roundTripDiscountBps: i === 8 ? 1000 : null,
  // Hedge trimmer opens next month ("Available from"); the canoe's window has ended (closed, not searchable).
  opensOn: i === 13 ? daysFromNow(30) : null,
  closesOn: i === 13 ? daysFromNow(60) : i === 14 ? daysFromNow(-5) : null,
  closed: i === 14,
}));

// ---- listing detail / quote fixtures (stand-ins for get_listing_detail / get_quote_inputs) ----
const MOCK_CONFIG = {
  serviceFeeBps: 1000,
  taxRateBps: 700,
  taxBase: "rental_and_service_fee",
  taxIncludesProtection: false,
  taxIncludesInstallation: false,
  holdAmountCents: 1500,
  maxRentalDays: 30,
  maxDeliveryFeeCents: 2500,
  protectionRateBps: 1000,
  serviceFeeMinCents: 0,
  protectionOffered: true,
  protectionPricingMode: "rental_bps",
  protectionItemValueBps: 300,
  protectionMinCents: 500,
  damageWaiverDeductibleCents: 5000,
  protectionCoverageCents: 15000,
  bookingHoldMinutes: 35,
};
const DELIVERY_RADIUS_MILES = 10;
const MOCK_TIERS = [
  { minDays: 3, percentOffBps: 500 },
  { minDays: 7, percentOffBps: 1000 },
];

/** Mirrors public.rental_last_day: rental days run from pickup up to (not including) return. */
function blockedOnRentalDays([blockStart, blockEnd], start, end) {
  const dayBefore = new Date(Date.parse(`${end}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const lastDay = dayBefore > start ? dayBefore : start;
  return blockStart <= lastDay && blockEnd >= start;
}

function listingDetail(id) {
  const l = CATALOG.find((x) => x.id === id);
  if (!l) return null;
  const cat = CATEGORIES.find((c) => c.slug === l.cat);
  return {
    id: l.id,
    title: l.title,
    description: `A well-kept ${l.title.toLowerCase()}, cleaned after every rental.`,
    biddingEnabled: l.bidding,
    area: l.area,
    lat: Math.round(l.lat * 100) / 100,
    lng: Math.round(l.lng * 100) / 100,
    publishedAt: new Date(l.created).toISOString(),
    updatedAt: new Date(l.created).toISOString(),
    category: cat ?? null,
    photos: [
      { path: `${l.id}/a`, alt: null },
      { path: `${l.id}/b`, alt: null },
    ],
    dailyRateCents: l.rate,
    totalUnits: l.units,
    discountTiers: MOCK_TIERS,
    status: l.closed ? "closed" : "published",
    opensOn: l.opensOn ?? null,
    closesOn: l.closesOn ?? null,
    noticeDays: l.opensOn || l.closesOn ? 0 : null,
    handoff: {
      pickupArea: `Near ${l.area}`,
      deliveryEnabled: l.delivery,
      tripFeeCents: l.delivery ? 1500 : null,
      deliveryRadiusMiles: l.delivery ? DELIVERY_RADIUS_MILES : null,
      installationOffered: l.installationFeeCents !== null,
      installationFeeCents: l.installationFeeCents,
    },
    blockedRanges: l.blocked ? [{ startsOn: l.blocked[0], endsOn: l.blocked[1] }] : [],
    owner: {
      firstName: "Maya",
      lastInitial: "L",
      avatarPath: null,
      city: "Omaha",
      memberSince: "2026-01-15T00:00:00Z",
    },
    holdAmountCents: MOCK_CONFIG.holdAmountCents,
    maxRentalDays: MOCK_CONFIG.maxRentalDays,
    similar: CATALOG.filter((x) => x.cat === l.cat && x.id !== l.id && !x.closed)
      .slice(0, 4)
      .map((x) => ({
        id: x.id,
        title: x.title,
        area: x.area,
        dailyRateCents: x.rate,
        photoPath: null,
      })),
  };
}

function quoteInputs({ target, start_date, end_date, delivery_zip }) {
  const l = CATALOG.find((x) => x.id === target);
  if (!l) return null;
  const overlaps = l.blocked && blockedOnRentalDays(l.blocked, start_date, end_date);
  return {
    listingId: l.id,
    dailyRateCents: l.rate,
    // Above the deductible, so protection stays offered (Phase 9b).
    itemValueCents: 20000,
    totalUnits: l.units,
    unitsAvailable: state.unitsAvailable[l.id] ?? l.units,
    discountTiers: MOCK_TIERS,
    deliveryEnabled: l.delivery,
    tripFeeCents: l.delivery ? 1500 : null,
    roundTripDiscountBps: l.roundTripDiscountBps,
    installationOffered: l.installationFeeCents !== null,
    installationFeeCents: l.installationFeeCents,
    deliveryZipCheck: delivery_zip ? zipCheck(l, delivery_zip) : null,
    blockedRanges: overlaps ? [{ startsOn: l.blocked[0], endsOn: l.blocked[1] }] : [],
    config: MOCK_CONFIG,
  };
}

/** Mirrors public.listing_delivery_zip_check (ZIP centroid vs pickup point, listing radius). */
function zipCheck(l, zip) {
  const z = ZIPS[zip];
  if (!z) return { zip, known: false, withinRadius: false };
  const miles = haversine(l.lat, l.lng, z.lat, z.lng) / 1609.344;
  return { zip, known: true, withinRadius: l.delivery && miles <= DELIVERY_RADIUS_MILES };
}

// Three windows a day; the 9am drop-off window and the 12pm return window are full (screen 05).
const WINDOWS = [
  ["09:00", "12:00"],
  ["12:00", "15:00"],
  ["15:00", "18:00"],
];
function deliverySlots({ target, start_date, end_date }) {
  const l = CATALOG.find((x) => x.id === target);
  if (!l || !l.delivery) return [];
  const dates = start_date === end_date ? [start_date] : [start_date, end_date];
  return dates.flatMap((date, d) =>
    WINDOWS.map(([windowStart, windowEnd], w) => {
      const key = `${target}|${date}|${windowStart}`;
      if (!state.slotIds.has(key)) state.slotIds.set(key, randomUUID());
      const id = state.slotIds.get(key);
      const taken = state.bookings.some((b) => b.slots.includes(id));
      return { id, date, windowStart, windowEnd, full: w === d || taken };
    }),
  );
}

const PRESETS = [
  { id: "morning", label: "Mornings", open: "08:00", close: "12:00" },
  { id: "afternoon", label: "Afternoons", open: "12:00", close: "17:00" },
  { id: "evening", label: "Evenings", open: "17:00", close: "21:00" },
];
/** A finished listing (every step saved), as the wizard would leave it. Window: today .. +29 days unless given. */
function completeListing(b) {
  return {
    description: "Cleaned after every rental.",
    opens_on: b.opensOn ?? daysFromNow(0),
    closes_on: b.closesOn ?? daysFromNow(29),
    notice_days: 0,
    available_weekdays: [0, 1, 2, 3, 4, 5, 6],
    pricing: { daily_rate_cents: 2500, quantity: 1, weekly_discount_bps: 1000, monthly_discount_bps: 2500 },
    blocked: [],
    hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open_time: "08:00:00", close_time: "12:00:00", capacity: 1 })),
    handoff: {
      pickup_area: "Near Dundee", pickup_zip: "68132", delivery_enabled: false, delivery_fee_cents: null,
      delivery_radius_miles: null, slot_capacity: 1, installation_offered: false, installation_fee_cents: null,
    },
    address: { street_address: "100 Dodge St", unit: null, city: "Omaha", region: "NE", google_place_id: null },
    photos: ["photo-1"],
  };
}
const OWNER_BIDDING_MIN_START_DAYS = 2;
const OWNER_CATEGORY = "0c0c0c0c-0000-4000-8000-000000000001";
const OWNER_TIERS = [
  { label: "Standard", min_value_cents: 0, max_value_cents: 100001, outcome: "publish" },
  { label: "High value", min_value_cents: 100001, max_value_cents: 500001, outcome: "review" },
  { label: "Over the limit", min_value_cents: 500001, max_value_cents: null, outcome: "reject" },
];
const OWNER_CONFIG = {
  min_listing_photos: 3, max_listing_photos: 8, max_photo_bytes: 3145728, max_rental_days: 30,
  max_discount_tiers: 3, max_discount_bps: 5000, max_blocked_ranges: 50, max_delivery_fee_cents: 5000,
  default_delivery_radius_miles: 10, max_delivery_radius_miles: 25, delivery_slot_minutes: 180,
  default_slot_capacity: 2, max_slot_capacity: 10, max_installation_fee_cents: 10000,
  auction_min_duration_minutes: 60, auction_max_duration_minutes: 10080,
  auction_min_end_before_cutoff_minutes: 90, auction_floor_enabled: false, auction_cap_enabled: false,
  auction_floor_bps: 3000, auction_cap_bps: 13000,
};
const pgError = (message, details = null) => ({ code: "P0001", message, details, hint: null });

/** Stand-in for public.create_booking: the real rules are covered by supabase/tests/bookings. */
function createBooking(b) {
  const l = CATALOG.find((x) => x.id === b.target);
  if (!l) return [400, pgError("listing_not_found")];
  // Phase 9d: the real block is in public.create_booking (supabase/tests/renter-balances).
  if (state.balances.some((x) => x.renterId === b.renter && x.status === "open")) return [400, pgError("unpaid_balance")];
  if (state.owned.has(b.target)) return [400, pgError("own_listing")];
  const slots = [b.drop_off_slot, b.return_slot].filter(Boolean);
  const all = deliverySlots(b);
  if (slots.some((id) => all.find((s) => s.id === id)?.full !== false)) {
    return [400, pgError("slot_full")];
  }
  const row = {
    id: randomUUID(),
    status: "pending_payment",
    expiresAt: new Date(Date.now() + MOCK_CONFIG.bookingHoldMinutes * 60_000).toISOString(),
    renter: b.renter,
    paymentStatus: "unpaid",
    sessionId: null, // Checkout Session recorded by record_checkout_session
    args: b,
    slots,
  };
  state.bookings.push(row);
  return [200, { id: row.id, status: row.status, expiresAt: row.expiresAt }];
}

// ---- Stripe stand-in (API at /v1/*, hosted checkout at /__mock/stripe/pay/:id) ----
// Phase 4b. The app's Stripe SDK points here via STRIPE_API_BASE. Paying sends a signed
// checkout.session.completed webhook to the app, like Stripe; it can be deferred to test that
// the success page waits for the webhook.
const APP_URL = process.env.MOCK_APP_URL ?? "http://127.0.0.1:3100";
const WEBHOOK_SECRET = process.env.MOCK_STRIPE_WEBHOOK_SECRET ?? "whsec_mock";
const isHoldActive = (bk) => bk.status === "pending_payment" && Date.parse(bk.expiresAt) > Date.now();
const findBooking = (id) => state.bookings.find((x) => x.id === id);

function stripeSession(s) {
  return {
    id: s.id,
    object: "checkout.session",
    url: `http://127.0.0.1:${PORT}/__mock/stripe/pay/${s.id}`,
    amount_total: s.amountTotal,
    currency: "usd",
    payment_method_types: ["card"],
    customer: s.customer,
    client_reference_id: s.bookingId,
    metadata: s.balanceId ? { kind: "balance", balance_id: s.balanceId, booking_id: s.bookingId } : { booking_id: s.bookingId },
    expires_at: s.expiresAt,
    status: s.status,
    payment_status: s.status === "complete" ? "paid" : "unpaid",
    payment_intent: s.paymentIntent,
    success_url: s.successUrl,
    cancel_url: s.cancelUrl,
  };
}

function createStripeSession(form) {
  let amountTotal = 0;
  for (const [k, v] of form) {
    const m = /^line_items\[(\d+)\]\[price_data\]\[unit_amount\]$/.exec(k);
    if (m) amountTotal += Number(v) * Number(form.get(`line_items[${m[1]}][quantity]`) ?? 1);
  }
  const s = {
    id: `cs_test_mock_${randomBytes(6).toString("hex")}`,
    bookingId: form.get("metadata[booking_id]"),
    balanceId: form.get("metadata[balance_id]"),
    customer: form.get("customer"),
    amountTotal,
    expiresAt: Number(form.get("expires_at")),
    setupFutureUsage: form.get("payment_intent_data[setup_future_usage]"),
    transferGroup: form.get("payment_intent_data[transfer_group]"),
    lineItems: [...form].filter(([k]) => k.startsWith("line_items")).length,
    successUrl: form.get("success_url"),
    cancelUrl: form.get("cancel_url"),
    status: "open",
    paymentIntent: null,
  };
  state.stripe.sessions.set(s.id, s);
  return s;
}

function signedEvent(type, s) {
  const payload = JSON.stringify({
    id: `evt_mock_${randomBytes(6).toString("hex")}`,
    object: "event",
    type,
    created: Math.floor(Date.now() / 1000),
    data: { object: stripeSession(s) },
  });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", WEBHOOK_SECRET).update(`${t}.${payload}`).digest("hex");
  return { payload, signature: `t=${t},v1=${v1}` };
}

async function deliverEvent(ev) {
  const res = await fetch(`${APP_URL}/api/stripe/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json", "stripe-signature": ev.signature },
    body: ev.payload,
  });
  state.stripe.deliveries.push({ status: res.status, body: await res.json().catch(() => null) });
}

/** Stand-in for public.apply_stripe_event: the real rules are covered by supabase/tests/payments. */
function applyStripeEvent(a) {
  if (state.stripe.applied.has(a.p_event_id)) return { outcome: "duplicate" };
  state.stripe.applied.add(a.p_event_id);
  const bk = findBooking(a.p_booking);
  if (!bk) return { outcome: "ignored" };
  if (a.p_type === "checkout.session.completed" && a.p_payment_status === "paid") {
    if (isHoldActive(bk) && bk.paymentStatus === "unpaid") {
      bk.status = "confirmed";
      bk.paymentStatus = "paid";
      const offer = offerFor(bk.id);
      if (offer) {
        offer.o.status = "paid";
        offer.a.status = "sold";
      }
      return { outcome: "confirmed", bookingId: bk.id };
    }
    if (bk.status === "pending_payment") bk.status = "expired";
    bk.paymentStatus = "refund_pending";
    return {
      outcome: "refund_required",
      bookingId: bk.id,
      paymentIntentId: a.p_payment_intent,
      amountCents: a.p_amount_cents,
      // Phase 9a: the payment_refunds row the app sends (Stripe key refund:<row id>).
      refundId: (bk.refundId ??= randomUUID()),
    };
  }
  if (a.p_type === "checkout.session.expired" && bk.status === "pending_payment") {
    bk.status = "expired";
    return { outcome: "released", bookingId: bk.id };
  }
  return { outcome: "ignored", bookingId: bk.id };
}

function checkoutContext({ target, renter }) {
  const bk = findBooking(target);
  if (!bk || bk.renter !== renter) return [400, pgError("booking_not_found")];
  if (bk.status === "pending_payment" && !isHoldActive(bk)) bk.status = "expired";
  const open = bk.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
  const listing = CATALOG.find((x) => x.id === bk.args.target);
  return [
    200,
    {
      booking: {
        id: bk.id,
        status: bk.status,
        expiresAt: bk.expiresAt,
        listingId: bk.args.target,
        listingTitle: listing?.title ?? "Listing",
        startDate: bk.args.start_date,
        endDate: bk.args.end_date,
        quantity: bk.args.quantity,
        handoff: bk.args.handoff,
        currency: "usd",
        amounts: bk.args.amounts,
      },
      openSession:
        open && open.status === "open"
          ? { id: open.id, url: stripeSession(open).url, expiresAt: new Date(open.expiresAt * 1000).toISOString() }
          : null,
      attempt: [...state.stripe.sessions.values()].filter((s) => s.bookingId === bk.id && s.recorded).length,
      customerId: state.stripe.customers.get(renter) ?? null,
      renterEmail: state.users.get(renter)?.email ?? null,
      sessionMinutes: 30,
      auctionId: bk.auctionId ?? null,
    },
  ];
}

function bookingStatus(user, target) {
  const bk = findBooking(target);
  if (!bk || bk.renter !== user.id) return null;
  const listing = CATALOG.find((x) => x.id === bk.args.target);
  const session = bk.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
  return {
    id: bk.id,
    status: bk.status === "pending_payment" && !isHoldActive(bk) ? "expired" : bk.status,
    expiresAt: bk.expiresAt,
    paymentStatus: bk.paymentStatus,
    sessionOpen: session?.status === "open",
    listingId: bk.args.target,
    listingTitle: listing?.title ?? "Listing",
    startDate: bk.args.start_date,
    endDate: bk.args.end_date,
    quantity: bk.args.quantity,
    handoff: bk.args.handoff,
    totalCents: bk.args.amounts.totalCents,
  };
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---- Auctions (Phase 5b). Stand-ins for get_auction_state / place_bid / listing_auctions and
// the winner's payment RPCs; the real rules are covered by supabase/tests/auctions. ----
const AUCTION_RULES = {
  maxBidsPerBidder: 3,
  minIncrementCents: 100,
  extensionWindowSeconds: 120,
  extensionSeconds: 120,
  maxExtensionSeconds: 600,
  paymentMinutes: 60,
};
/** The simulated second bidder (never a signed-in e2e user). */
const OTHER_BIDDER = "0b1dde70-0000-4000-8000-000000000001";
const iso = (ms) => new Date(ms).toISOString();
const findAuction = (id) => state.auctions.find((a) => a.id === id);

function auctionPhase(a) {
  if (a.status !== "open") return a.status;
  const t = Date.now();
  if (t < a.startsAt) return "scheduled";
  if (t < a.endsAt) return "live";
  return "ended";
}

const rankedBids = (a) =>
  [...a.bids].sort((x, y) => y.amount - x.amount || x.placedAt - y.placedAt || x.seq - y.seq);

/** Closes a due auction lazily (like get_auction_state): the leader gets a 60-minute offer. */
function advanceAuction(a) {
  if (a.status !== "open" || Date.now() < a.endsAt) return;
  const leader = rankedBids(a)[0];
  if (!leader) {
    a.status = "unsold";
    return;
  }
  const days = 2;
  const rental = leader.amount * days;
  const fee = Math.round(rental * 0.1);
  const tax = Math.round((rental + fee) * 0.07);
  const booking = {
    id: randomUUID(),
    status: "pending_payment",
    expiresAt: iso(Date.now() + AUCTION_RULES.paymentMinutes * 60_000),
    renter: leader.bidder,
    paymentStatus: "unpaid",
    sessionId: null,
    auctionId: a.id,
    args: {
      target: a.listingId,
      start_date: a.startDate,
      end_date: a.endDate,
      quantity: 1,
      handoff: "pickup",
      protection: false,
      amounts: {
        rentalCents: rental, discountCents: 0, serviceFeeCents: fee, deliveryCents: 0,
        installationCents: 0, protectionCents: 0, taxCents: tax,
        totalCents: rental + fee + tax, holdCents: MOCK_CONFIG.holdAmountCents,
      },
    },
    slots: [],
  };
  state.bookings.push(booking);
  a.offers.push({
    bidder: leader.bidder,
    rank: 1,
    status: "pending",
    bookingId: booking.id,
    dailyRateCents: leader.amount,
    expiresAt: booking.expiresAt,
    paymentStartedAt: null,
  });
  a.status = "offered";
}

function auctionStateJson(a, user) {
  advanceAuction(a);
  const phase = auctionPhase(a);
  const ranked = rankedBids(a);
  const highest = ranked[0]?.amount ?? null;
  const order = [...new Set([...a.bids].sort((x, y) => x.seq - y.seq).map((b) => b.bidder))];
  const label = (bidder) => `Bidder ${order.indexOf(bidder) + 1}`;
  let viewer = null;
  if (user) {
    const mine = a.bids.filter((b) => b.bidder === user.id).length;
    const offer = [...a.offers].reverse().find((o) => o.bidder === user.id) ?? null;
    const bk = offer ? findBooking(offer.bookingId) : null;
    const session = bk?.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
    viewer = {
      isOwner: state.owned.has(a.listingId),
      bidsPlaced: mine,
      bidsRemaining: Math.max(AUCTION_RULES.maxBidsPerBidder - mine, 0),
      leading: ranked[0]?.bidder === user.id,
      offer: offer && {
        status: offer.status,
        expiresAt: offer.expiresAt,
        bookingId: offer.bookingId,
        dailyRateCents: offer.dailyRateCents,
        paymentStartedAt: offer.paymentStartedAt,
        finishPaymentBy:
          offer.paymentStartedAt && offer.status === "pending" && session?.status === "open"
            ? iso(session.expiresAt * 1000)
            : null,
        rank: offer.rank,
      },
    };
  }
  return {
    id: a.id,
    listingId: a.listingId,
    listingTitle: CATALOG.find((x) => x.id === a.listingId)?.title ?? null,
    status: a.status,
    phase,
    startDate: a.startDate,
    endDate: a.endDate,
    quantity: 1,
    startingPriceCents: a.startingPriceCents,
    startsAt: iso(a.startsAt),
    endsAt: iso(a.endsAt),
    originalEndsAt: iso(a.originalEndsAt),
    latestEndsAt: iso(a.originalEndsAt + AUCTION_RULES.maxExtensionSeconds * 1000),
    pickupCutoff: iso(a.endsAt + 86_400_000),
    serverNow: iso(Date.now()),
    highestBidCents: highest,
    minNextBidCents:
      phase === "scheduled" || phase === "live"
        ? highest !== null
          ? highest + AUCTION_RULES.minIncrementCents
          : a.startingPriceCents
        : null,
    maxBidCents: a.capCents ?? null,
    floorCents: a.floorCents ?? null,
    capCents: a.capCents ?? null,
    bidCount: a.bids.length,
    rules: {
      maxBidsPerBidder: AUCTION_RULES.maxBidsPerBidder,
      minIncrementCents: AUCTION_RULES.minIncrementCents,
      extensionWindowSeconds: AUCTION_RULES.extensionWindowSeconds,
      extensionSeconds: AUCTION_RULES.extensionSeconds,
      paymentMinutes: AUCTION_RULES.paymentMinutes,
    },
    bids: ranked.map((b) => ({
      id: b.id,
      label: label(b.bidder),
      amountCents: b.amount,
      placedAt: iso(b.placedAt),
      mine: Boolean(user && b.bidder === user.id),
    })),
    winner: null,
    viewer,
  };
}

/** Mirrors public.place_bid's checks (order and codes). Returns [status, body]. */
function placeBid(a, bidder, amount, { checkProfile = true } = {}) {
  if (!a) return [400, pgError("auction_not_found")];
  const t = Date.now();
  if (a.status !== "open" || t >= a.endsAt) return [400, pgError("ended")];
  if (t < a.startsAt) return [400, pgError("not_started")];
  if (checkProfile && state.owned.has(a.listingId)) return [400, pgError("own_auction")];
  if (checkProfile && !state.profiles.get(bidder)?.onboarding_completed_at) {
    return [400, pgError("not_eligible")];
  }
  if (a.bids.filter((b) => b.bidder === bidder).length >= AUCTION_RULES.maxBidsPerBidder) {
    return [400, pgError("max_bids")];
  }
  const highest = rankedBids(a)[0]?.amount ?? null;
  const min = highest !== null ? highest + AUCTION_RULES.minIncrementCents : a.startingPriceCents;
  if (!Number.isInteger(amount) || amount < min) {
    return [400, pgError("too_low", JSON.stringify({ minBidCents: min }))];
  }
  const bid = { id: randomUUID(), bidder, amount, placedAt: t, seq: (a.seq = (a.seq ?? 0) + 1) };
  a.bids.push(bid);
  // A bid at the Book now price ends bidding at once.
  if (a.capCents != null && amount >= a.capCents) {
    a.endsAt = a.originalEndsAt = t;
    return [200, bid];
  }
  if (a.endsAt - t <= AUCTION_RULES.extensionWindowSeconds * 1000) {
    a.endsAt = Math.min(
      a.endsAt + AUCTION_RULES.extensionSeconds * 1000,
      a.originalEndsAt + AUCTION_RULES.maxExtensionSeconds * 1000,
    );
  }
  return [200, bid];
}

function listingAuctions(ids) {
  const out = [];
  for (const listingId of ids ?? []) {
    const mine = state.auctions.filter((a) => a.listingId === listingId && a.status !== "cancelled");
    const a =
      mine.find((x) => x.status === "open" || x.status === "offered") ?? mine.at(-1) ?? null;
    if (!a) continue;
    const ranked = rankedBids(a);
    out.push({
      listingId,
      auctionId: a.id,
      phase: auctionPhase(a),
      startingPriceCents: a.startingPriceCents,
      highestBidCents: ranked[0]?.amount ?? null,
      bidCount: a.bids.length,
      startsAt: iso(a.startsAt),
      endsAt: iso(a.endsAt),
    });
  }
  return { serverNow: iso(Date.now()), auctions: out };
}

const offerFor = (bookingId) => {
  for (const a of state.auctions) {
    const o = a.offers.find((x) => x.bookingId === bookingId);
    if (o) return { a, o };
  }
  return null;
};

function hostedCheckoutPage(s) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mock Stripe Checkout</title></head>
<body><main><h1>Mock Stripe Checkout</h1>
<p data-testid="stripe-amount">Pay $${(s.amountTotal / 100).toFixed(2)}</p>
<form method="post" action="/__mock/stripe/pay/${escapeHtml(s.id)}/complete"><button type="submit">Pay</button>
<a href="${escapeHtml(s.cancelUrl)}" role="button" style="margin-left:1rem">Cancel</a></form>
<p><a href="${escapeHtml(s.cancelUrl)}">Back</a></p></main></body></html>`;
}

async function handleStripe(req, res, p, raw) {
  const form = new URLSearchParams(raw.toString());
  const key = req.headers["idempotency-key"];
  const reply = (status, body) => {
    if (key && status < 500) state.stripe.idempotent.set(key, [status, body]);
    return json(res, status, body);
  };
  if (key && state.stripe.idempotent.has(key)) {
    const [status, body] = state.stripe.idempotent.get(key);
    return json(res, status, body);
  }
  if (p === "/v1/customers" && req.method === "POST") {
    const id = `cus_mock_${randomBytes(4).toString("hex")}`;
    return reply(200, { id, object: "customer", email: form.get("email") });
  }
  if (p === "/v1/checkout/sessions" && req.method === "POST") {
    return reply(200, stripeSession(createStripeSession(form)));
  }
  const one = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(p);
  if (one) {
    const s = state.stripe.sessions.get(one[1]);
    if (!s) return json(res, 404, { error: { type: "invalid_request_error", code: "resource_missing" } });
    if (one[2]) {
      if (s.status !== "open")
        return json(res, 400, { error: { type: "invalid_request_error", message: "Session is not open." } });
      s.status = "expired";
    }
    return reply(200, stripeSession(s));
  }
  if (p === "/v1/refunds" && req.method === "POST") {
    const refund = { id: `re_mock_${randomBytes(4).toString("hex")}`, object: "refund", status: "succeeded", payment_intent: form.get("payment_intent") };
    state.stripe.refunds.push(refund);
    return reply(200, refund);
  }
  return json(res, 404, { error: { type: "invalid_request_error", message: `mock: ${p}` } });
}

function haversine(aLat, aLng, bLat, bLng) {
  const r = (d) => (d * Math.PI) / 180;
  const h =
    Math.sin(r(bLat - aLat) / 2) ** 2 +
    Math.cos(r(aLat)) * Math.cos(r(bLat)) * Math.sin(r(bLng - aLng) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}

const ZIPS = {
  68132: { lat: 41.2589, lng: -95.9784 },
  68102: { lat: 41.2562, lng: -95.9327 },
  68512: { lat: 40.7729, lng: -96.6459 },
};

function searchCatalog(a) {
  const q = (a.q ?? "").trim().toLowerCase();
  const zip = a.center_lat == null && a.zip_code ? ZIPS[a.zip_code] : null;
  if (a.center_lat == null && a.zip_code && !zip) return [];
  const center = {
    lat: a.center_lat ?? zip?.lat ?? CENTER.lat,
    lng: a.center_lng ?? zip?.lng ?? CENTER.lng,
  };
  const radiusM = Math.min(a.radius_miles ?? 25, 100) * 1609.344;
  let rows = CATALOG.filter((l) => !l.closed).map((l) => ({
    ...l,
    dist: haversine(center.lat, center.lng, l.lat, l.lng),
  })).filter(
    (l) =>
      l.dist <= radiusM &&
      (!q || l.title.toLowerCase().includes(q)) &&
      (a.min_price_cents == null || l.rate >= a.min_price_cents) &&
      (a.max_price_cents == null || l.rate <= a.max_price_cents) &&
      (!a.category_slug || l.cat === a.category_slug) &&
      (!a.delivery_only || l.delivery) &&
      (!a.bidding_only || l.bidding) &&
      (!a.start_date ||
        !a.end_date ||
        !l.blocked ||
        !blockedOnRentalDays(l.blocked, a.start_date, a.end_date)),
  );
  const by =
    {
      price_asc: (x, y) => x.rate - y.rate,
      price_desc: (x, y) => y.rate - x.rate,
      newest: (x, y) => y.created - x.created,
    }[a.sort_by] ?? ((x, y) => x.dist - y.dist);
  rows.sort((x, y) => by(x, y) || x.dist - y.dist);
  const size = Math.min(a.page_size ?? PAGE_SIZE, 48);
  const page = Math.max(a.page_number ?? 1, 1);
  const total = rows.length;
  return rows.slice((page - 1) * size, page * size).map((l) => ({
    id: l.id,
    title: l.title,
    category_slug_out: l.cat,
    category_name: CATEGORIES.find((c) => c.slug === l.cat)?.name ?? null,
    daily_rate_cents: l.rate,
    approx_area: l.area,
    approx_lat: Math.round(l.lat * 100) / 100,
    approx_lng: Math.round(l.lng * 100) / 100,
    distance_meters: l.dist,
    delivery_enabled: l.delivery,
    trip_fee_cents: l.delivery ? 1500 : null,
    bidding_enabled: l.bidding,
    photo_path: null,
    available_from: l.opensOn && l.opensOn > daysFromNow(0) ? l.opensOn : null,
    total_count: total,
  }));
}

const now = () => new Date().toISOString();
const token = (n = 24) => randomBytes(n).toString("hex");
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

function jwtFor(user) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u({ sub: user.id, email: user.email, role: "authenticated", aud: "authenticated", exp })}.${token(16)}`;
}

function userJson(u) {
  return {
    id: u.id,
    aud: "authenticated",
    role: "authenticated",
    email: u.email,
    email_confirmed_at: u.email_confirmed_at,
    new_email: u.new_email ?? undefined,
    app_metadata: { provider: u.provider, providers: [u.provider] },
    user_metadata: u.user_metadata,
    identities: [],
    created_at: u.created_at,
    updated_at: u.created_at,
  };
}

function session(u) {
  const access = jwtFor(u);
  const refresh = token();
  state.sessions.set(access, u.id);
  state.refresh.set(refresh, u.id);
  return {
    access_token: access,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: refresh,
    user: userJson(u),
  };
}

function createUser({ email, provider, name, confirmed = true }) {
  const [first, ...rest] = (name ?? "").split(" ");
  const u = {
    id: randomUUID(),
    email,
    email_confirmed_at: confirmed ? now() : null,
    provider,
    user_metadata: name ? { full_name: name } : {},
    created_at: now(),
  };
  state.users.set(u.id, u);
  // Mirrors the handle_new_user() trigger.
  state.profiles.set(u.id, {
    id: u.id,
    first_name: first || null,
    last_name: rest.join(" ") || null,
    avatar_path: null,
    city: null,
    postal_code: null,
    intended_use: null,
    active_mode: "renting",
    owner_enabled_at: null,
    accepted_terms_version: null,
    terms_accepted_at: null,
    onboarding_completed_at: null,
  });
  return u;
}

const findByEmail = (email) =>
  [...state.users.values()].find((u) => u.email?.toLowerCase() === email.toLowerCase());

function sendEmail(to, type, redirectTo, userId) {
  const mail = {
    to,
    type,
    token: String(Math.floor(100000 + Math.random() * 900000)),
    token_hash: token(16),
    redirect_to: redirectTo,
    expired: false,
    used: false,
    userId,
  };
  state.emails.push(mail);
  return mail;
}

// Mirrors profiles_before_update(): server-stamped fields + onboarding completion.
const WRITABLE = [
  "first_name",
  "last_name",
  "avatar_path",
  "city",
  "postal_code",
  "intended_use",
  "active_mode",
  "accepted_terms_version",
];
function updateProfile(id, patch) {
  const old = state.profiles.get(id);
  const row = { ...old };
  for (const k of Object.keys(patch)) {
    if (!WRITABLE.includes(k))
      return {
        error: { code: "42501", message: `permission denied for column ${k}` },
        status: 401,
      };
    row[k] = patch[k];
  }
  if (row.accepted_terms_version !== old.accepted_terms_version) row.terms_accepted_at = now();
  if (!row.owner_enabled_at && row.active_mode === "owning") row.owner_enabled_at = now();
  const user = state.users.get(id);
  if (
    !old.onboarding_completed_at &&
    user?.email_confirmed_at &&
    row.first_name &&
    row.last_name &&
    row.city &&
    row.postal_code &&
    row.terms_accepted_at
  ) {
    row.onboarding_completed_at = now();
  }
  state.profiles.set(id, row);
  return { row };
}

// ---------------------------------------------------------------------------------------------
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks);
}
function json(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}
function bearerUser(req) {
  const auth = req.headers.authorization ?? "";
  const id = state.sessions.get(auth.replace(/^Bearer\s+/i, ""));
  return id ? state.users.get(id) : null;
}
function addParams(url, params) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}
function filePart(buf, contentType) {
  const m = /boundary=(.+)$/.exec(contentType ?? "");
  if (!m) return { type: contentType, bytes: buf };
  const boundary = Buffer.from(`--${m[1]}`);
  let start = 0;
  while ((start = buf.indexOf(boundary, start)) !== -1) {
    const headerEnd = buf.indexOf("\r\n\r\n", start);
    if (headerEnd === -1) break;
    const header = buf.subarray(start, headerEnd).toString();
    const next = buf.indexOf(boundary, headerEnd);
    const ct = /content-type:\s*([^\r\n]+)/i.exec(header);
    if (ct && ct[1].startsWith("image/")) {
      return { type: ct[1].trim(), bytes: buf.subarray(headerEnd + 4, next - 2) };
    }
    start = headerEnd;
  }
  return { type: "application/octet-stream", bytes: buf };
}

const server = createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    res.setHeader(
      "access-control-allow-headers",
      req.headers["access-control-request-headers"] ?? "*",
    );
    res.setHeader("access-control-expose-headers", "content-range, x-supabase-api-version");
  }
  if (req.method === "OPTIONS") return res.writeHead(204).end();

  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (process.env.MOCK_LOG === "1")
    console.log(
      `[mock] ${req.method} ${url.pathname}${url.search} auth=${(req.headers.authorization ?? "").slice(0, 30)} apikey=${req.headers.apikey ?? ""}`,
    );
  const p = url.pathname;
  const raw = req.method === "GET" || req.method === "HEAD" ? Buffer.alloc(0) : await readBody(req);
  const body = () => (raw.length ? JSON.parse(raw.toString()) : {});

  try {
    // ---------------- control ----------------
    if (p === "/__mock/health") return json(res, 200, { ok: true });
    if (p === "/__mock/search-fail")
      return ((state.searchFailures = body().count ?? 1), json(res, 200, { ok: true }));
    if (p === "/__mock/quote-fail")
      return ((state.quoteFailures = body().count ?? 1), json(res, 200, { ok: true }));
    if (p === "/__mock/units") {
      const b = body();
      state.unitsAvailable[b.listingId] = b.unitsAvailable;
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/own") {
      state.owned.add(body().listingId);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/bookings") return json(res, 200, state.bookings);
    // ---- Auction control (Phase 5b) ----
    if (p === "/__mock/auction") {
      const b = body();
      const t = Date.now();
      const a = {
        id: randomUUID(),
        listingId: b.listingId,
        startDate: "2027-03-10",
        endDate: "2027-03-12",
        startingPriceCents: b.startingPriceCents ?? 1000,
        capCents: b.capCents ?? null,
        floorCents: b.floorCents ?? null,
        startsAt: t + (b.startsIn ?? -3600) * 1000,
        endsAt: t + (b.endsIn ?? 3600) * 1000,
        originalEndsAt: t + (b.endsIn ?? 3600) * 1000,
        status: "open",
        bids: [],
        offers: [],
      };
      state.auctions.push(a);
      return json(res, 200, { id: a.id });
    }
    if (p === "/__mock/auction/bid") {
      const b = body();
      const [status, out] = placeBid(findAuction(b.auctionId), OTHER_BIDDER, b.amountCents, {
        checkProfile: false,
      });
      return json(res, status, out);
    }
    if (p === "/__mock/auction/end") {
      const a = findAuction(body().auctionId);
      if (!a) return json(res, 404, { error: "no such auction" });
      a.endsAt = a.originalEndsAt = Date.now() - 1000;
      return json(res, 200, { ok: true });
    }
    // ---- Stripe mock control ----
    if (p.startsWith("/v1/")) return handleStripe(req, res, p, raw);
    if (p === "/__mock/stripe/state") {
      return json(res, 200, {
        sessions: [...state.stripe.sessions.values()],
        refunds: state.stripe.refunds,
        deliveries: state.stripe.deliveries,
      });
    }
    if (p === "/__mock/stripe/defer") {
      state.stripe.defer = body().on !== false;
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/stripe/deliver") {
      const events = state.stripe.deferred.splice(0);
      for (const ev of events) await deliverEvent(ev);
      return json(res, 200, { delivered: events.length });
    }
    if (p === "/__mock/stripe/expire-hold") {
      const bk = state.bookings.at(-1);
      if (bk) bk.expiresAt = new Date(Date.now() - 1000).toISOString();
      return json(res, 200, { ok: Boolean(bk) });
    }
    const pay = /^\/__mock\/stripe\/pay\/([^/]+)(\/complete)?$/.exec(p);
    if (pay) {
      const s = state.stripe.sessions.get(pay[1]);
      if (!s) return json(res, 404, { error: "no such session" });
      if (!pay[2]) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        return res.end(hostedCheckoutPage(s));
      }
      if (s.status === "open") {
        s.status = "complete";
        s.paymentIntent = `pi_mock_${randomBytes(4).toString("hex")}`;
        const ev = signedEvent("checkout.session.completed", s);
        if (state.stripe.defer) state.stripe.deferred.push(ev);
        else await deliverEvent(ev);
      }
      res.writeHead(303, { location: s.successUrl.replace("{CHECKOUT_SESSION_ID}", s.id) });
      return res.end();
    }
    if (p === "/__mock/reset") return (reset(), json(res, 200, { ok: true }));
    if (p === "/__mock/scenario")
      return ((state.scenario = { ...state.scenario, ...body() }), json(res, 200, state.scenario));
    if (p === "/__mock/seed-user") {
      const b = body();
      const u = createUser({
        email: b.email,
        provider: b.provider ?? "google",
        name: b.name ?? "Seed User",
      });
      if (b.owner) {
        Object.assign(state.profiles.get(u.id), { owner_enabled_at: now(), active_mode: "owning" });
      }
      if (b.onboarded) {
        Object.assign(state.profiles.get(u.id), {
          city: "Omaha",
          postal_code: "68132",
          intended_use: "renting",
          accepted_terms_version: "2026-11",
          terms_accepted_at: now(),
          onboarding_completed_at: now(),
        });
      }
      return json(res, 200, { id: u.id });
    }
    // Demo mode only (scripts/demo): a real pending_payment booking the checkout API can pay.
    if (p === "/__mock/demo/pending-booking") {
      const b = body();
      const row = {
        id: randomUUID(), status: "pending_payment", expiresAt: iso(Date.now() + 7 * 86_400_000),
        renter: b.renterId, paymentStatus: "unpaid", sessionId: null, slots: [],
        args: {
          target: b.listingId, start_date: b.startDate, end_date: b.endDate, quantity: 1,
          handoff: "pickup", protection: false,
          amounts: { rentalCents: 5000, discountCents: 0, serviceFeeCents: 500, deliveryCents: 0,
            installationCents: 0, protectionCents: 0, taxCents: 390, totalCents: 5890, holdCents: MOCK_CONFIG.holdAmountCents },
        },
      };
      state.bookings.push(row);
      return json(res, 200, { id: row.id });
    }
    if (p === "/__mock/last-email") {
      const to = url.searchParams.get("to");
      const mail = [...state.emails].reverse().find((m) => !to || m.to === to);
      return mail ? json(res, 200, mail) : json(res, 404, { error: "no email" });
    }
    if (p === "/__mock/expire-emails")
      return (state.emails.forEach((m) => (m.expired = true)), json(res, 200, { ok: true }));
    if (p === "/__mock/state") {
      return json(res, 200, {
        users: [...state.users.values()].map(userJson),
        profiles: [...state.profiles.values()],
        deleted: state.deleted,
        objects: [...state.objects.keys()],
      });
    }

    // ---------------- auth ----------------
    if (p === "/auth/v1/authorize") {
      const redirectTo = url.searchParams.get("redirect_to");
      const provider = url.searchParams.get("provider");
      const sc = state.scenario;
      if (sc.outcome === "cancel") {
        res.writeHead(302, {
          location: addParams(redirectTo, {
            error: "access_denied",
            error_code: "access_denied",
            error_description: "User cancelled login",
          }),
        });
        return res.end();
      }
      if (sc.outcome === "no_email") {
        res.writeHead(302, {
          location: addParams(redirectTo, {
            error: "server_error",
            error_description: "Error getting user email from external provider",
          }),
        });
        return res.end();
      }
      let user = findByEmail(sc.email);
      if (sc.outcome === "duplicate" || !user) {
        // "duplicate": provider returned an unverified copy of an existing email → new user.
        // "unverified": first sign-in whose provider email isn't verified (e.g. some Facebook accounts).
        const confirmed = sc.outcome !== "duplicate" && sc.outcome !== "unverified";
        user = createUser({ email: sc.email, provider, name: sc.name, confirmed });
      }
      const code = token(12);
      state.codes.set(code, user.id);
      res.writeHead(302, { location: addParams(redirectTo, { code }) });
      return res.end();
    }

    if (p === "/auth/v1/token") {
      const grant = url.searchParams.get("grant_type");
      const b = body();
      if (grant === "pkce") {
        const id = state.codes.get(b.auth_code);
        if (!id || !b.code_verifier)
          return json(res, 400, { code: "flow_state_not_found", msg: "invalid flow state" });
        state.codes.delete(b.auth_code);
        return json(res, 200, session(state.users.get(id)));
      }
      if (grant === "refresh_token") {
        const id = state.refresh.get(b.refresh_token);
        if (!id)
          return json(res, 400, { code: "refresh_token_not_found", msg: "Invalid Refresh Token" });
        return json(res, 200, session(state.users.get(id)));
      }
      return json(res, 400, { code: "unsupported_grant_type" });
    }

    if (p === "/auth/v1/otp") {
      const b = body();
      if (String(b.email).includes("ratelimit")) {
        return json(res, 429, {
          code: "over_email_send_rate_limit",
          msg: "email rate limit exceeded",
        });
      }
      sendEmail(b.email, "email", url.searchParams.get("redirect_to"), null);
      return json(res, 200, {});
    }

    if (p === "/auth/v1/verify") {
      const b = body();
      const mail = [...state.emails]
        .reverse()
        .find((m) =>
          b.token_hash ? m.token_hash === b.token_hash : m.to === b.email && m.token === b.token,
        );
      if (!mail || mail.used || mail.expired) {
        return json(res, 403, { code: "otp_expired", msg: "Email link is invalid or has expired" });
      }
      mail.used = true;
      if (mail.type === "email_change") {
        const u = state.users.get(mail.userId);
        u.email = u.new_email;
        u.new_email = null;
        u.email_confirmed_at = now();
        return json(res, 200, session(u));
      }
      let user = findByEmail(mail.to);
      if (!user) user = createUser({ email: mail.to, provider: "email", name: "" });
      user.email_confirmed_at ??= now();
      return json(res, 200, session(user));
    }

    if (p === "/auth/v1/user") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "bad_jwt", msg: "invalid JWT" });
      if (req.method === "PUT") {
        const b = body();
        if (b.email) {
          const other = findByEmail(b.email);
          if (other && other.id !== user.id)
            return json(res, 422, {
              code: "email_exists",
              msg: "A user with this email address has already been registered",
            });
          user.new_email = b.email;
          sendEmail(b.email, "email_change", url.searchParams.get("redirect_to"), user.id);
        }
      }
      return json(res, 200, userJson(user));
    }

    if (p === "/auth/v1/logout") {
      const auth = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
      state.sessions.delete(auth);
      return res.writeHead(204).end();
    }

    const adminUser = /^\/auth\/v1\/admin\/users\/([^/]+)$/.exec(p);
    if (adminUser && req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
      return json(res, 401, { msg: "not admin" });
    }
    // auth-js deleteUser() first GETs the user, then DELETEs it.
    if (adminUser && req.method === "GET") {
      const u = state.users.get(adminUser[1]);
      return u ? json(res, 200, userJson(u)) : json(res, 404, { code: "user_not_found" });
    }
    const adminDelete = adminUser;
    if (adminDelete && req.method === "DELETE") {
      state.users.delete(adminDelete[1]);
      state.profiles.delete(adminDelete[1]);
      state.deleted.push(adminDelete[1]);
      return json(res, 200, {});
    }

    // ---------------- PostgREST ----------------
    if (p === "/rest/v1/rpc/account_email_conflict") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const conflict = [...state.users.values()].some(
        (u) => u.id !== user.id && u.email?.toLowerCase() === user.email?.toLowerCase(),
      );
      return json(res, 200, conflict);
    }

    if (p === "/rest/v1/rpc/account_has_related_data") {
      // The e2e accounts own nothing; the real rule is covered by the PGlite tests.
      return json(res, 200, false);
    }

    if (p === "/rest/v1/profiles") {
      const user = bearerUser(req);
      if (!user)
        return json(res, 401, { code: "42501", message: "permission denied for table profiles" });
      const idFilter = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
      const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");
      // RLS: own row only.
      const visible = idFilter === user.id ? [state.profiles.get(user.id)].filter(Boolean) : [];
      let rows = visible;
      if (req.method === "PATCH") {
        if (!visible.length) rows = [];
        else {
          const result = updateProfile(user.id, body());
          if (result.error) return json(res, result.status, result.error);
          rows = [result.row];
        }
      }
      if (wantsObject) {
        if (rows.length !== 1)
          return json(res, 406, {
            code: "PGRST116",
            message: "JSON object requested, multiple (or no) rows returned",
          });
        return json(res, 200, rows[0]);
      }
      return json(res, 200, rows);
    }

    if (p === "/rest/v1/rpc/list_reviews") {
      return json(res, 200, { average: null, count: 0, items: [], ownerId: null, owner: null });
    }
    // ---------------- Public config (stand-in for get_app_config) ----------------
    if (p === "/rest/v1/rpc/get_app_config") {
      return json(res, 200, {
        auth: {
          providers: [
            { id: "google", enabled: true },
            { id: "facebook", enabled: false },
            { id: "email", enabled: true },
            { id: "apple", enabled: false },
          ],
          emailResendSeconds: 60,
        },
        legal: { termsVersion: "2026-11", termsUrl: "/legal/terms", privacyUrl: "/legal/privacy" },
        features: { bidMaxCap: false, bidStartFloor: false },
        avatar: { maxInputBytes: 10 * 1024 * 1024, minEdgePx: 320, outputPx: 512, acceptedTypes: ["image/jpeg", "image/png", "image/webp"] },
        places: { minChars: 3, debounceMs: 250, countries: ["us"] },
        listing: {
          photos: { min: 1, max: 4, maxBytes: 3 * 1024 * 1024, minEdgePx: 320, acceptedTypes: ["image/jpeg", "image/png", "image/webp"] },
          pricing: {
            maxRentalDays: 30, weeklyDiscountMinDays: 7, monthlyDiscountMinDays: 30, maxDiscountBps: 5000,
            suggestedRateBps: 400, suggestedRateMinCents: 500,
          },
          window: {
            maxAdvanceDays: 180, maxOpenDays: 30, noticeOptions: [0, 1, 2], sameDayMinLeadMinutes: 120,
            closeReminderDays: 3, maxBlockedRanges: 50,
          },
          handoff: {
            presets: PRESETS,
            pickupSlotMinutes: 60, deliverySlotMinutes: 120, defaultSlotCapacity: 1, maxSlotCapacity: 10,
            maxTurnaroundDays: 2, maxDeliveryFeeCents: 5000, defaultDeliveryRadiusMiles: 10,
            maxDeliveryRadiusMiles: 25, maxInstallationFeeCents: 10000,
          },
          bidding: {
            minStartDays: 2, floorBps: 7000, capBps: 13000, incrementCents: 100, closeBeforePickupHours: 24,
            antiSnipeWindowSeconds: 120, antiSnipeExtensionSeconds: 120, antiSnipeMaxSeconds: 600, paymentMinutes: 60,
          },
        },
      });
    }

    // ---------------- Search (stand-in for search_listings / search_filter_options) ----------------
    if (p === "/rest/v1/rpc/search_filter_options") {
      return json(res, 200, {
        categories: CATEGORIES,
        defaultCenter: { lat: CENTER.lat, lng: CENTER.lng, label: "Omaha, NE" },
        defaultRadiusMiles: 25,
        maxRadiusMiles: 100,
        pageSize: PAGE_SIZE,
        maxDailyRateCents: Math.max(...CATALOG.filter((l) => !l.closed).map((l) => l.rate)),
      });
    }
    if (p === "/rest/v1/rpc/search_listings") {
      if (state.searchFailures > 0) {
        state.searchFailures -= 1;
        return json(res, 500, { message: "mock: search failure" });
      }
      return json(res, 200, searchCatalog(body()));
    }

    // ---------------- Listing detail and quotes ----------------
    if (p === "/rest/v1/rpc/get_listing_detail") {
      return json(res, 200, listingDetail(body().target));
    }
    if (p === "/rest/v1/rpc/get_quote_inputs") {
      if (state.quoteFailures > 0) {
        state.quoteFailures -= 1;
        return json(res, 500, { message: "mock: quote failure" });
      }
      return json(res, 200, quoteInputs(body()));
    }
    if (p === "/rest/v1/rpc/listing_unavailable_days") {
      // Stand-in: owner-blocked days only (the DB tests cover bookings, holds and quantities).
      const { target, p_from, p_to } = body();
      const l = CATALOG.find((x) => x.id === target);
      const days = [];
      if (l?.blocked) {
        for (let d = new Date(`${l.blocked[0]}T00:00:00Z`); d <= new Date(`${l.blocked[1]}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
          const iso = d.toISOString().slice(0, 10);
          if (iso >= p_from && iso <= p_to) days.push(iso);
        }
      }
      return json(res, 200, days);
    }
    if (p === "/rest/v1/rpc/get_delivery_slots") {
      return json(res, 200, deliverySlots(body()));
    }
    if (p === "/rest/v1/rpc/viewer_owns_listing") {
      if (!bearerUser(req)) return json(res, 401, { code: "42501", message: "permission denied" });
      return json(res, 200, state.owned.has(body().target));
    }
    // ---------------- Renter balances (Phase 9d) ----------------
    if (p === "/__mock/balances") {
      const b = body();
      state.balances.push(...b.items.map((x) => ({ status: "open", canOffset: false, ...x, renterId: b.userId })));
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/balances/state") return json(res, 200, state.balances);
    if (p === "/rest/v1/rpc/my_balances" || p === "/rest/v1/rpc/my_unpaid_balance_cents" || p === "/rest/v1/rpc/offset_renter_balance") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const open = state.balances.filter((x) => x.renterId === user.id && x.status === "open");
      const total = open.reduce((n, x) => n + x.remainingCents, 0);
      if (p.endsWith("my_unpaid_balance_cents")) return json(res, 200, total);
      if (p.endsWith("my_balances")) {
        return json(res, 200, {
          totalCents: total,
          offsetAvailableCents: 0,
          items: open.map(({ renterId: _r, status: _s, ...x }) => x),
        });
      }
      const bal = open.find((x) => x.id === body().target);
      if (!bal) return json(res, 400, pgError("balance_not_found"));
      if (!bal.canOffset) return json(res, 400, pgError("offset_unavailable"));
      bal.status = "offset";
      return json(res, 200, { status: "offset", amountCents: bal.remainingCents });
    }
    if (p === "/rest/v1/rpc/balance_checkout_start" || p === "/rest/v1/rpc/balance_checkout_opened") {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      if (p.endsWith("opened")) return json(res, 200, null);
      const bal = state.balances.find((x) => x.id === a.p_balance && x.renterId === a.p_renter);
      if (!bal) return json(res, 400, pgError("balance_not_found"));
      if (bal.status !== "open") return json(res, 400, pgError("balance_settled"));
      bal.attempts = (bal.attempts ?? 0) + 1;
      return json(res, 200, {
        balanceId: bal.id, bookingId: bal.bookingId, kind: bal.kind, amountCents: bal.remainingCents,
        idempotencyKey: `balance:${bal.id}:${bal.attempts}`, expiresMinutes: 60, listingTitle: bal.listingTitle, customerId: null,
      });
    }
    if (p === "/rest/v1/rpc/apply_stripe_money_event") {
      // Stand-in for the balance branch only; the real rules are in supabase/tests/renter-balances.
      const a = body();
      if (state.stripe.applied.has(a.p_event_id)) return json(res, 200, { outcome: "duplicate" });
      state.stripe.applied.add(a.p_event_id);
      const bal = state.balances.find((x) => x.id === a.p_object?.metadata?.balance_id);
      if (a.p_type === "checkout.session.completed" && bal && a.p_object.payment_status === "paid") {
        if (bal.status !== "open") return json(res, 200, { outcome: "already_applied", bookingId: bal.bookingId });
        bal.status = "paid";
        return json(res, 200, { outcome: "balance_paid", bookingId: bal.bookingId });
      }
      return json(res, 200, { outcome: "ignored" });
    }
    if (p === "/rest/v1/rpc/create_booking") {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
        return json(res, 401, {
          code: "42501",
          message: "permission denied for function create_booking",
        });
      }
      const [status, out] = createBooking(body());
      return json(res, status, out);
    }

    // ---------------- Auctions (Phase 5b) ----------------
    if (p === "/rest/v1/rpc/listing_auctions") {
      return json(res, 200, listingAuctions(body().p_listings));
    }
    if (p === "/rest/v1/rpc/get_auction_state") {
      const a = findAuction(body().target);
      return json(res, 200, a ? auctionStateJson(a, bearerUser(req)) : null);
    }
    if (p === "/rest/v1/rpc/place_bid") {
      const user = bearerUser(req);
      if (!user) return json(res, 400, pgError("not_eligible"));
      const a = findAuction(body().target);
      const [status, out] = placeBid(a, user.id, body().p_amount_cents);
      if (status !== 200) return json(res, status, out);
      return json(res, 200, {
        ...auctionStateJson(a, user),
        bid: { id: out.id, amountCents: out.amount, placedAt: iso(out.placedAt) },
      });
    }

    // ---------------- Payments (Phase 4b) ----------------
    const serviceOnly = [
      "auction_offer_context",
      "auction_rebook",
      "auction_start_payment",
      "checkout_context",
      "save_payment_customer",
      "record_checkout_session",
      "apply_stripe_event",
      "payment_session_completed",
      "payment_session_closed",
      "record_refund_result",
      "record_refund_result_by_id",
      "claim_notification_emails",
      "mark_notification_email",
      "payment_reconcile_candidates",
    ];
    const rpcName = p.startsWith("/rest/v1/rpc/") ? p.slice("/rest/v1/rpc/".length) : null;
    if (rpcName && serviceOnly.includes(rpcName)) {
      if (req.headers.authorization !== `Bearer ${SERVICE_KEY}`) {
        return json(res, 401, { code: "42501", message: `permission denied for function ${rpcName}` });
      }
      const a = body();
      if (rpcName === "auction_offer_context") {
        const auction = findAuction(a.target);
        if (!auction) return json(res, 400, pgError("auction_not_found"));
        advanceAuction(auction);
        const o = [...auction.offers].reverse().find((x) => x.bidder === a.renter);
        if (!o) return json(res, 400, pgError("no_offer"));
        const bk = findBooking(o.bookingId);
        if (bk && o.status === "pending" && !isHoldActive(bk)) {
          bk.status = "expired";
          o.status = "lapsed";
        }
        const session = bk?.sessionId ? state.stripe.sessions.get(bk.sessionId) : null;
        return json(res, 200, {
          auctionId: auction.id,
          listingId: auction.listingId,
          startDate: auction.startDate,
          endDate: auction.endDate,
          quantity: 1,
          offer: {
            status: o.status,
            expiresAt: o.expiresAt,
            dailyRateCents: o.dailyRateCents,
            bookingId: o.bookingId,
          },
          bookingStatus: bk?.status ?? null,
          sessionStarted: session?.status === "open",
        });
      }
      if (rpcName === "auction_rebook") {
        const auction = findAuction(a.target);
        const o = auction?.offers.find((x) => x.bidder === a.renter && x.status === "pending");
        const bk = o ? findBooking(o.bookingId) : null;
        if (!bk) return json(res, 400, pgError("no_offer"));
        bk.args = { ...bk.args, amounts: a.amounts, protection: a.protection, installation: a.installation };
        return json(res, 200, { id: bk.id });
      }
      if (rpcName === "auction_start_payment") {
        const bk = findBooking(a.target);
        const found = offerFor(a.target);
        if (!bk || !found || bk.renter !== a.renter) return json(res, 400, pgError("no_offer"));
        if (found.o.status !== "pending" || !isHoldActive(bk)) return json(res, 400, pgError("offer_expired"));
        const session = Date.parse(a.p_session_expires_at);
        if (found.o.paymentStartedAt) {
          if (session > Date.parse(bk.expiresAt)) return json(res, 400, pgError("hold_ending"));
        } else {
          found.o.paymentStartedAt = iso(Date.now());
          bk.expiresAt = found.o.expiresAt = iso(Math.max(session + 120_000, Date.parse(bk.expiresAt)));
        }
        return json(res, 200, { expiresAt: bk.expiresAt, paymentStartedAt: found.o.paymentStartedAt });
      }
      if (rpcName === "checkout_context") {
        const [status, out] = checkoutContext(a);
        return json(res, status, out);
      }
      if (rpcName === "save_payment_customer") {
        if (!state.stripe.customers.has(a.renter)) state.stripe.customers.set(a.renter, a.customer_id);
        return json(res, 200, null);
      }
      if (rpcName === "record_checkout_session") {
        const bk = findBooking(a.target);
        const s = state.stripe.sessions.get(a.p_session_id);
        if (!bk || !s) return json(res, 400, pgError("booking_not_found"));
        if (a.p_amount_cents !== bk.args.amounts.totalCents) return json(res, 400, pgError("amount_mismatch"));
        s.recorded = true;
        bk.sessionId = s.id;
        return json(res, 200, { id: s.id, url: stripeSession(s).url, expiresAt: a.p_expires_at });
      }
      if (rpcName === "apply_stripe_event") return json(res, 200, applyStripeEvent(a));
      if (rpcName === "payment_session_closed") {
        const bk = findBooking(a.p_booking);
        if (bk && bk.status === "pending_payment") {
          bk.status = "expired";
          return json(res, 200, { outcome: "released", bookingId: bk.id });
        }
        return json(res, 200, { outcome: "ignored" });
      }
      if (rpcName === "record_refund_result" || rpcName === "record_refund_result_by_id") {
        const bk = state.bookings.find((x) => x.paymentStatus === "refund_pending");
        if (bk && a.p_ok) bk.paymentStatus = "refunded";
        return json(res, 200, null);
      }
      if (rpcName === "claim_notification_emails") return json(res, 200, []);
      if (rpcName === "payment_reconcile_candidates")
        return json(res, 200, { pending: [], stale: [], refunds: [] });
      return json(res, 200, { outcome: "ignored" });
    }
    if (p === "/rest/v1/rpc/get_booking_payment_status") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      return json(res, 200, bookingStatus(user, body().target));
    }
    if (p === "/rest/v1/rpc/cancel_booking") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const bk = findBooking(body().target);
      if (!bk || bk.renter !== user.id || !isHoldActive(bk)) return json(res, 200, false);
      bk.status = "cancelled";
      return json(res, 200, true);
    }

    // ---------------- Pickup windows and handoff (Phase 8a). Stand-ins for the SECURITY DEFINER functions;
    // the real rules (roles, windows, PINs, holds) are covered by supabase/tests/handoff.test.ts. ----
    if (p === "/__mock/pickup-slots") {
      const b = body();
      state.pickup.set(b.listingId, b.slots);
      return json(res, 200, { ok: true });
    }
    if (p === "/rest/v1/rpc/pickup_slots") return json(res, 200, state.pickup.get(body().target) ?? []);
    if (p === "/rest/v1/listing_pickup_hours") {
      const n = state.pickup.has((url.searchParams.get("listing_id") ?? "").replace(/^eq\./, "")) ? 1 : 0;
      res.setHeader("content-range", n ? "0-0/1" : "*/0");
      return json(res, 200, n ? [{ id: "hours" }] : []);
    }
    if (p === "/__mock/handoff") {
      const b = body();
      state.handoff.set(b.bookingId, b.state);
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/handoff/patch") {
      const b = body();
      const cur = state.handoff.get(b.bookingId);
      if (!cur) return json(res, 404, { error: "no_handoff" });
      Object.assign(cur, b.patch ?? {});
      if (b.leg) Object.assign(cur.legs.find((l) => l.leg === b.leg.leg) ?? {}, b.leg.patch);
      return json(res, 200, cur);
    }
    // Phase 9c damage claims: stand-ins (caps, windows, split and settlement are covered by
    // supabase/tests/damage-claims.test.ts and damage-waiver.test.ts).
    const claimRpc = /^\/rest\/v1\/rpc\/(file_damage_claim|respond_damage_claim|withdraw_damage_claim)$/.exec(p);
    if (claimRpc) {
      if (!bearerUser(req)) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const st = state.handoff.get(a.target);
      if (!st) return json(res, 400, pgError("booking_not_found"));
      const now = new Date().toISOString();
      if (claimRpc[1] === "file_damage_claim") {
        const lim = st.claimLimits;
        if (!lim) return json(res, 400, pgError("not_allowed"));
        if (a.p_amount > lim.maxCents) return json(res, 400, pgError("claim_above_max"));
        const renterCents = lim.protected ? Math.min(a.p_amount, lim.deductibleCents) : a.p_amount;
        st.damageReportedAt = now;
        st.actions = st.actions.filter((x) => !["complete_review", "report_damage", "return_review"].includes(x));
        st.claimLimits = null;
        st.damageClaim = {
          id: randomUUID(), status: "open", amountCents: a.p_amount, maxCents: lim.maxCents, itemValueCents: lim.itemValueCents,
          protected: lim.protected, deductibleCents: lim.deductibleCents, renterCents, waiverCents: a.p_amount - renterCents,
          payableCents: null, needsEvidence: a.p_amount > lim.autoMaxCents, lossKind: a.p_loss_kind, description: a.p_description,
          respondBy: new Date(Date.now() + 48 * 3600_000).toISOString(), respondedAt: null, renterResponse: null, renterNote: null,
          settledAt: null, photos: a.p_photos, evidence: [], actions: ["withdraw", "add_evidence"],
        };
      } else if (claimRpc[1] === "respond_damage_claim") {
        const c = st.damageClaim;
        if (!c || !c.actions.includes("respond")) return json(res, 400, pgError("not_allowed"));
        Object.assign(c, {
          status: a.p_response === "accept" ? "accepted" : "manual_review", renterResponse: a.p_response, respondedAt: now,
          payableCents: a.p_response === "accept" ? c.amountCents : null, actions: a.p_response === "accept" ? [] : ["add_note"],
        });
        if (a.p_response === "accept") st.status = "completed";
      } else {
        if (!st.damageClaim) return json(res, 400, pgError("claim_not_found"));
        Object.assign(st.damageClaim, { status: "withdrawn", actions: [] });
        st.status = "completed";
      }
      return json(res, 200, st);
    }
    const handoffRpc = /^\/rest\/v1\/rpc\/(get_handoff_state|mark_arrived|mark_on_my_way|issue_handoff_pin|respond_condition|confirm_installation)$/.exec(p);
    if (handoffRpc) {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const bookingId = a.target ?? [...state.handoff.keys()].find((k) => state.handoff.get(k).legs.some((l) => l.id === a.p_leg));
      const st = state.handoff.get(bookingId);
      if (!st) return json(res, 400, pgError("booking_not_found"));
      const leg = st.legs.find((l) => l.id === a.p_leg);
      const now = new Date().toISOString();
      const fn = handoffRpc[1];
      if (fn === "mark_arrived" && leg) {
        leg.youArrivedAt = now;
        leg.actions = leg.actions.filter((x) => x !== "arrived" && x !== "on_my_way").concat(["issue_pin", "fallback"]);
      }
      if (fn === "mark_on_my_way" && leg) {
        leg.status = "en_route";
        leg.onMyWayAt = now;
        leg.actions = leg.actions.filter((x) => x !== "on_my_way");
      }
      if (fn === "issue_handoff_pin" && leg) {
        const expiresAt = new Date(Date.now() + 3600_000).toISOString();
        leg.pin = { expiresAt, attemptsLeft: 5 };
        return json(res, 200, { pin: "123456", expiresAt, attemptsLeft: 5 });
      }
      if (fn === "respond_condition") st.actions = st.actions.filter((x) => x !== "respond_condition");
      if (fn === "confirm_installation") st.actions = st.actions.filter((x) => x !== "confirm_installation");
      return json(res, 200, st);
    }

    // ---------------- Messaging and notifications (Phase 8b). Stand-ins for the SECURITY DEFINER functions;
    // the real rules (parties, redaction, rate limit, mapping, priority) are covered by
    // supabase/tests/messaging.test.ts and notifications.test.ts. ----
    if (p === "/__mock/messaging") {
      const b = body();
      state.msg.threads.set(b.bookingId, { viewerRole: "renter", otherName: "Olivia", listingTitle: "Folding tables", unread: 0, ...b.thread });
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/notifications") {
      const b = body();
      state.msg.notes = b.items ?? [];
      state.msg.prefs = b.prefs ?? [];
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/messaging/reports") return json(res, 200, state.msg.reports);
    const msgRpc = /^\/rest\/v1\/rpc\/(get_viewer_unread|list_messages|mark_thread_read|send_message|report_message|list_threads|list_notifications|mark_notifications_read|get_notification_preferences|set_notification_preference)$/.exec(p);
    if (msgRpc) {
      if (!bearerUser(req)) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const th = state.msg.threads.get(a.target);
      switch (msgRpc[1]) {
        case "get_viewer_unread":
          return json(res, 200, {
            messages: [...state.msg.threads.values()].reduce((n, t) => n + t.unread, 0),
            notifications: state.msg.notes.filter((n) => !n.readAt).length,
          });
        case "list_messages":
          if (!th) return json(res, 400, pgError("thread_closed"));
          return json(res, 200, {
            threadId: "90000000-0000-4000-8000-000000000001",
            viewerRole: th.viewerRole,
            otherRole: th.viewerRole === "renter" ? "owner" : "renter",
            otherName: th.otherName,
            listingTitle: th.listingTitle,
            messages: th.messages ?? [],
            hasMore: false,
          });
        case "mark_thread_read":
          if (th) th.unread = 0;
          return json(res, 200, null);
        case "send_message": {
          if (!th) return json(res, 400, pgError("thread_closed"));
          const text = String(a.p_body ?? "").trim();
          if (!text) return json(res, 400, pgError("invalid_message"));
          const hidden = text.replace(/(?<!\d)(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g, "[phone hidden]");
          const m = { id: (th.messages ?? []).length + 1, body: hidden, redacted: hidden !== text, createdAt: new Date().toISOString(), mine: true, role: th.viewerRole, senderName: "You" };
          th.messages = [...(th.messages ?? []), m];
          return json(res, 200, m);
        }
        case "report_message":
          state.msg.reports.push({ messageId: a.p_message, reason: a.p_reason });
          return json(res, 200, null);
        case "list_threads":
          return json(res, 200, []);
        case "list_notifications":
          return json(res, 200, { items: state.msg.notes });
        case "mark_notifications_read": {
          const now = new Date().toISOString();
          let n = 0;
          for (const it of state.msg.notes) if (!it.readAt && (!a.p_ids || a.p_ids.includes(it.id))) { it.readAt = now; n += 1; }
          return json(res, 200, n);
        }
        case "get_notification_preferences":
          return json(res, 200, state.msg.prefs);
        case "set_notification_preference": {
          const pref = state.msg.prefs.find((x) => x.type === a.p_type);
          if (!pref) return json(res, 400, pgError("invalid_request"));
          if (pref.critical) return json(res, 400, pgError("critical_locked"));
          pref.inApp = a.p_in_app;
          return json(res, 200, null);
        }
      }
    }

    // ---------------- Dashboards (Phase 7). Stand-ins for the dashboard_* RPCs: they serve what a
    // test seeded for the signed-in user and nothing else, so a second user sees empty lists. The real
    // scoping rules (RLS, address hiding) are covered by supabase/tests/dashboards.test.ts. ----
    if (p === "/__mock/dashboard") {
      const b = body();
      state.dash.set(b.userId, b);
      return json(res, 200, { ok: true });
    }
    // ---------------- Paid cancellations and owner earnings (Phase 9b). Stand-ins; the real tiers, fees
    // and buckets are covered by supabase/tests/cancellation, owner-cancel and earnings. ----
    if (p === "/__mock/cancel") {
      const b = body();
      state.cancel.set(b.bookingId, { quote: b.quote, ownerRow: b.ownerRow ?? null, nextTier: b.nextTier ?? null });
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/cancel/advance") {
      // The policy moves on (e.g. the clock passed a tier boundary) before the user confirms.
      const c = state.cancel.get(body().bookingId);
      if (c?.nextTier) c.quote = { ...c.quote, ...c.nextTier };
      return json(res, 200, { ok: true });
    }
    if (p === "/__mock/earnings") {
      const b = body();
      state.earnings.set(b.userId, { summary: b.summary, pages: b.pages ?? {}, deductions: b.deductions ?? [] });
      return json(res, 200, { ok: true });
    }
    if (p === "/rest/v1/rpc/booking_cancel_quote" || p === "/rest/v1/rpc/booking_cancel_paid") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const c = state.cancel.get(a.target);
      if (!c) return json(res, 400, { code: "P0001", message: "booking_not_found" });
      if (c.cancelled) return json(res, 400, { code: "P0001", message: "already_cancelled" });
      if (p.endsWith("booking_cancel_quote")) return json(res, 200, c.quote);
      if (a.p_expected_tier !== c.quote.tier) {
        return json(res, 400, { code: "P0001", message: "tier_changed", details: JSON.stringify({ tier: c.quote.tier }) });
      }
      c.cancelled = true;
      for (const d of state.dash.values()) {
        if (d.details?.[a.target]) d.details[a.target] = { ...d.details[a.target], status: "cancelled", nextAction: "none" };
      }
      if (c.ownerRow) c.ownerRow = { ...c.ownerRow, status: "cancelled" };
      return json(res, 200, {
        status: "cancelled", tier: c.quote.tier, refundCents: c.quote.refundCents,
        ownerFeeCents: c.quote.role === "owner" ? (c.quote.ownerFeeCents ?? 0) : null,
        listingsPaused: false, refund: null,
      });
    }
    if (p === "/rest/v1/bookings" && req.method === "GET") {
      // Owner side of /bookings/[id] (owner-view.tsx): ?id=eq.<uuid>, maybeSingle.
      const id = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
      const row = state.cancel.get(id)?.ownerRow ?? null;
      const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");
      if (wantsObject) return row ? json(res, 200, row) : json(res, 406, { code: "PGRST116", message: "no rows" });
      return json(res, 200, row ? [row] : []);
    }
    if (p === "/rest/v1/rpc/owner_earnings_summary" || p === "/rest/v1/rpc/owner_earnings_bookings") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const e = state.earnings.get(user.id);
      if (!e) return json(res, 400, { code: "P0001", message: "no earnings fixture" });
      if (p.endsWith("summary")) return json(res, 200, e.summary);
      const a = body();
      const pg = e.pages[a.p_tab] ?? { total: 0, rows: [] };
      const per = 10;
      const page = a.p_page ?? 1;
      return json(res, 200, {
        tab: a.p_tab, page, pageSize: per, total: pg.rows.length,
        rows: pg.rows.slice((page - 1) * per, page * per), deductions: e.deductions ?? pg.deductions ?? [],
      });
    }
    if (p.startsWith("/rest/v1/rpc/dashboard_") || p === "/rest/v1/rpc/get_renter_booking_detail") {
      const user = bearerUser(req);
      if (!user) return json(res, 401, { code: "42501", message: "permission denied" });
      const a = body();
      const d = state.dash.get(user.id) ?? {};
      const page = (rows) => {
        const off = a.p_offset ?? 0;
        return { total: rows.length, items: rows.slice(off, off + (a.p_limit ?? 10)) };
      };
      const name = p.split("/").pop();
      const bookings = d.bookings ?? [];
      if (name === "dashboard_renter_bookings") return json(res, 200, page(bookings.filter((x) => x.tab === a.p_tab)));
      if (name === "dashboard_renter_bids") return json(res, 200, page(d.bids ?? []));
      if (name === "dashboard_renter_saved") return json(res, 200, page(d.saved ?? []));
      if (name === "dashboard_renter_counts") {
        const n = (t) => bookings.filter((x) => x.tab === t).length;
        return json(res, 200, {
          upcoming: n("upcoming"), active: n("active"), past: n("past"),
          saved: (d.saved ?? []).length, bids: (d.bids ?? []).length,
        });
      }
      if (name === "get_renter_booking_detail") return json(res, 200, (d.details ?? {})[a.target] ?? null);
      if (name === "dashboard_owner_listings") {
        const rows = [...state.owner.listings.values()]
          .filter((l) => l.owner_id === user.id)
          .map((l) => ({
            id: l.id, title: l.title, status: l.status, photoPath: null, pausedReason: l.paused_reason ?? null,
            reviewNote: null, biddingEnabled: Boolean(l.bidding_enabled), updatedAt: l.updated_at,
          }));
        return json(res, 200, page(rows));
      }
      if (name === "dashboard_owner_bookings") return json(res, 200, page(d.ownerBookings ?? []));
      if (name === "dashboard_owner_auctions") return json(res, 200, page(d.ownerAuctions ?? []));
      if (name === "dashboard_owner_summary") {
        const by = { draft: 0, pending_review: 0, published: 0, paused: 0, closed: 0, archived: 0 };
        for (const l of state.owner.listings.values()) if (l.owner_id === user.id) by[l.status] += 1;
        return json(res, 200, {
          upcomingBookings: (d.ownerBookings ?? []).filter((x) => x.status === "confirmed").length,
          listingsByStatus: by,
          auctionsRunning: (d.ownerAuctions ?? []).filter((x) => x.phase === "live").length,
          pendingEarningsCents: d.pendingEarningsCents ?? 0,
          earningsNote: d.earningsNote ?? "Payouts start once enabled",
        });
      }
      if (name === "dashboard_badges") return json(res, 200, d.badges ?? { renting: 0, owning: 0 });
      return json(res, 404, { code: "PGRST202", message: "no such function" });
    }

    // ---------------- Owner listing wizard (Phase 6). Stand-ins for the 6a RPCs and tables; the real
    // rules are covered by supabase/tests/listing-wizard. One in-memory listing per seeded id. ----
    if (p === "/__mock/owner-listing") {
      const b = body();
      const id = b.id ?? randomUUID();
      state.owner.listings.set(id, {
        id,
        owner_id: b.ownerId,
        status: b.status ?? "draft",
        wizard_step: 7,
        updated_at: now(),
        review_note: null,
        bidding_enabled: false,
        title: b.title ?? "Cordless drill",
        description: "",
        category_id: OWNER_CATEGORY,
        item_value_cents: b.valueCents ?? 5000,
        approx_area: "Dundee",
        paused_reason: b.status === "paused" ? "owner" : null,
        upcoming: b.upcoming ?? 0,
        openAuction: Boolean(b.openAuction),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        turnaround_days: 0,
        ...(b.complete === false ? {} : completeListing(b)),
      });
      if (b.payouts !== undefined)
        state.owner.payouts.set(b.ownerId, { details_submitted: b.payouts, payouts_enabled: b.payouts });
      return json(res, 200, { id });
    }
    if (p === "/__mock/owner-state")
      return json(res, 200, {
        listings: [...state.owner.listings.values()],
        deleted: state.owner.deleted,
      });
    const ownerUser = p.startsWith("/rest/v1/") ? bearerUser(req) : null;
    const eq = (k) => (url.searchParams.get(k) ?? "").replace(/^eq\./, "");
    const ownerRows = (rows) =>
      (req.headers.accept ?? "").includes("vnd.pgrst.object")
        ? rows.length === 1
          ? json(res, 200, rows[0])
          : json(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" })
        : json(res, 200, rows);
    if (p === "/rest/v1/platform_config") return ownerRows([OWNER_CONFIG]);
    if (p === "/rest/v1/categories") return json(res, 200, [{ id: OWNER_CATEGORY, name: "Tools" }]);
    if (p === "/rest/v1/listing_value_tiers") return json(res, 200, OWNER_TIERS);
    if (p === "/rest/v1/owner_payout_accounts") {
      const row = ownerUser && state.owner.payouts.get(ownerUser.id);
      return json(res, 200, row ? [{ requirements_due: [], ...row }] : []);
    }
    if (p === "/rest/v1/listings" && req.method === "GET") {
      if (!ownerUser) return json(res, 401, { code: "42501", message: "permission denied" });
      const rows = [...state.owner.listings.values()].filter(
        (l) =>
          l.owner_id === ownerUser.id &&
          (!eq("id") || l.id === eq("id")) &&
          (!eq("status") || l.status === eq("status")),
      );
      return ownerRows(rows);
    }
    {
      const table = /^\/rest\/v1\/(listing_[a-z_]+)$/.exec(p)?.[1];
      const l = table ? state.owner.listings.get(eq("listing_id")) : null;
      const rowsOf = {
        listing_pricing: () => (l?.pricing ? [l.pricing] : []),
        listing_handoff: () => (l?.handoff ? [l.handoff] : []),
        listing_pickup_hours: () => l?.hours ?? [],
        listing_availability: () => (l?.blocked ?? []).map((r) => ({ starts_on: r.startsOn, ends_on: r.endsOn, kind: "blocked" })),
        listing_private_address: () => (l?.address ? [l.address] : []),
        listing_photos: () => (l?.photos ?? []).map((storage_path, position) => ({ storage_path, position })),
      }[table];
      if (rowsOf) return ownerRows(rowsOf());
      if (["listing_discount_tiers", "listing_auction_drafts"].includes(table)) return ownerRows([]);
    }
    // Google Places API (New) stand-in plus the server-side helpers it feeds. The mock only knows two
    // places: a street address ("dodge") and a city ("omaha"); anything else has no suggestions.
    // POST /__mock/google { mode: "ok" | "fail" } switches it; GET shows the calls.
    if (p === "/__mock/google") {
      if (req.method === "POST") state.google = { mode: body().mode ?? "ok", calls: [] };
      return json(res, 200, state.google);
    }
    if (p === "/v1/places:autocomplete") {
      const g = state.google;
      const input = String(body().input ?? "").toLowerCase();
      g.calls.push({ kind: "autocomplete", input });
      if (g.mode === "fail") return json(res, 500, { error: { message: "mock outage" } });
      const hit = (id, main, secondary) => ({
        placePrediction: {
          placeId: id,
          text: { text: `${main}, ${secondary}` },
          structuredFormat: { mainText: { text: main }, secondaryText: { text: secondary } },
        },
      });
      const suggestions = [];
      if (input.includes("dodge")) suggestions.push(hit("mock-place-dodge-st", "4812 Dodge St", "Omaha, NE, USA"));
      if (input.includes("omaha")) suggestions.push(hit("mock-place-omaha-city", "Omaha", "NE, USA"));
      return json(res, 200, { suggestions });
    }
    const googlePlace = /^\/v1\/places\/(mock-place-[a-z-]+)$/.exec(p);
    if (googlePlace) {
      const g = state.google;
      g.calls.push({ kind: "details", id: googlePlace[1] });
      if (g.mode === "fail") return json(res, 500, { error: { message: "mock outage" } });
      const part = (longText, types, shortText = longText) => ({ longText, shortText, types });
      const city = [part("Omaha", ["locality"]), part("Nebraska", ["administrative_area_level_1"], "NE")];
      return json(
        res,
        200,
        googlePlace[1] === "mock-place-dodge-st"
          ? {
              id: googlePlace[1],
              addressComponents: [
                part("4812", ["street_number"]),
                part("Dodge Street", ["route"], "Dodge St"),
                part("Dundee", ["neighborhood"]),
                ...city,
                part("68132", ["postal_code"]),
              ],
              location: { latitude: 41.2565, longitude: -95.9345 },
            }
          : { id: googlePlace[1], addressComponents: city, location: { latitude: 41.2565, longitude: -95.9345 } },
      );
    }
    if (p === "/rest/v1/rpc/places_rate_hit") return json(res, 200, true);
    if (p === "/rest/v1/rpc/nearest_zip") return json(res, 200, "68132");
    if (p === "/rest/v1/rpc/listing_delivery_point_check") return json(res, 200, true);
    // AI listing draft: the OpenRouter stand-in plus the usage RPCs (real limits: route.test.ts).
    // POST /__mock/ai { mode: "ok" | "fail" | "invalid" | "limit" } picks the next answers.
    if (p === "/__mock/ai") {
      if (req.method === "POST") state.owner.ai = { mode: body().mode ?? "ok", calls: 0, lastBody: null };
      return json(res, 200, state.owner.ai);
    }
    if (p === "/api/v1/chat/completions") {
      const ai = state.owner.ai;
      ai.calls += 1;
      ai.lastBody = body();
      if (ai.mode === "fail") return json(res, 500, { error: { message: "provider down" } });
      const content =
        ai.mode === "invalid"
          ? "Sorry, I can't help with that."
          : JSON.stringify({
              title: "Cordless drill with case",
              description: "A cordless drill shown with its battery and carry case.",
              category: "Tools",
            });
      return json(res, 200, { choices: [{ message: { role: "assistant", content } }] });
    }
    if (p === "/rest/v1/rpc/ai_draft_reserve" && bearerUser(req)) {
      if (state.owner.ai.mode === "limit") return json(res, 400, pgError("ai_daily_limit"));
      return json(res, 200, { usageId: randomUUID(), model: "mock/vision", timeoutSeconds: 10 });
    }
    if (p === "/rest/v1/rpc/ai_draft_finish") return json(res, 204, undefined);
    const ownerRpc = /^\/rest\/v1\/rpc\/(listing_[a-z_]+)$/.exec(p);
    if (ownerRpc && ownerUser) {
      const a = body();
      const l = state.owner.listings.get(a.target);
      const fn = ownerRpc[1];
      if (fn === "listing_draft_create") {
        const id = randomUUID();
        state.owner.listings.set(id, {
          id,
          owner_id: ownerUser.id,
          status: "draft",
          wizard_step: 1,
          updated_at: now(),
          title: "",
          description: "",
          category_id: null,
          item_value_cents: 0,
          approx_area: "",
          upcoming: 0,
        });
        return json(res, 200, { id });
      }
      if (!l || l.owner_id !== ownerUser.id) return json(res, 400, pgError("listing_not_found"));
      const tier = (c) =>
        OWNER_TIERS.find((t) => c >= t.min_value_cents && (t.max_value_cents == null || c < t.max_value_cents));
      if (fn === "listing_edit_locks")
        return json(res, 200, {
          upcomingBookings: l.upcoming,
          minQuantity: l.upcoming > 0 ? 1 : 0,
          quantityLocked: l.upcoming > 0,
          itemValueLocked: l.upcoming > 0,
          deliveryLocked: false,
          installationLocked: false,
          auctionLocked: l.openAuction,
          lockedRanges: [],
          archiveBlockedBy: l.upcoming > 0 ? "has_upcoming_bookings" : l.openAuction ? "auction_open" : null,
        });
      if (fn === "listing_save_basics") {
        const t = tier(a.p_item_value_cents);
        if (t.outcome === "reject") return json(res, 400, pgError("value_too_high"));
        if (l.upcoming > 0 && a.p_item_value_cents !== l.item_value_cents)
          return json(res, 400, pgError("locked_item_value"));
        Object.assign(l, {
          title: a.p_title, description: a.p_description ?? l.description, category_id: a.p_category_id ?? l.category_id,
          item_value_cents: a.p_item_value_cents, updated_at: now(),
        });
        if (l.status === "published" && t.outcome === "review") l.status = "pending_review";
        return json(res, 200, { status: l.status, outcome: t.outcome, tierLabel: t.label, updatedAt: l.updated_at });
      }
      if (fn === "listing_photos_commit") {
        Object.assign(l, { photos: a.p_paths, updated_at: now() });
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_pricing") {
        const w = a.p_weekly_discount_bps;
        const m = a.p_monthly_discount_bps;
        if (w > OWNER_CONFIG.max_discount_bps || m > OWNER_CONFIG.max_discount_bps) return json(res, 400, pgError("discount_over_max"));
        if (m < w) return json(res, 400, pgError("monthly_below_weekly"));
        l.pricing = { daily_rate_cents: a.p_daily_rate_cents, quantity: a.p_quantity, weekly_discount_bps: w, monthly_discount_bps: m };
        l.updated_at = now();
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_availability") {
        if (a.p_weekdays.length === 0) return json(res, 400, pgError("invalid_weekdays"));
        Object.assign(l, {
          opens_on: a.p_opens_on, closes_on: a.p_closes_on, notice_days: a.p_notice_days,
          available_weekdays: a.p_weekdays, blocked: a.p_ranges, updated_at: now(),
        });
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_pickup_hours") {
        const days = l.available_weekdays ?? [0, 1, 2, 3, 4, 5, 6];
        const per = a.p_presets
          ? a.p_presets.map((id) => PRESETS.find((x) => x.id === id)).filter(Boolean).map((x) => [x.open, x.close])
          : [...new Set((a.p_hours ?? []).map((h) => `${h.open}|${h.close}`))].map((k) => k.split("|"));
        if (per.length === 0) return json(res, 400, pgError("invalid_hours"));
        l.hours = days.flatMap((weekday) =>
          per.map(([o, c]) => ({ weekday, open_time: `${o.slice(0, 5)}:00`, close_time: `${c.slice(0, 5)}:00`, capacity: a.p_capacity ?? 1 })),
        );
        l.updated_at = now();
        return json(res, 200, {
          updatedAt: l.updated_at,
          hours: l.hours.map((h) => ({ weekday: h.weekday, open: h.open_time.slice(0, 5), close: h.close_time.slice(0, 5) })),
        });
      }
      if (fn === "listing_save_handoff") {
        if (a.p_delivery_enabled && a.p_delivery_fee_cents > OWNER_CONFIG.max_delivery_fee_cents)
          return json(res, 400, pgError("fee_over_max"));
        l.handoff = {
          pickup_area: a.p_pickup_area, pickup_zip: a.p_zip, delivery_enabled: a.p_delivery_enabled,
          delivery_fee_cents: a.p_delivery_fee_cents, delivery_radius_miles: a.p_delivery_radius_miles,
          slot_capacity: a.p_slot_capacity, installation_offered: a.p_installation_offered,
          installation_fee_cents: a.p_installation_fee_cents,
        };
        Object.assign(l, { approx_area: a.p_area, turnaround_days: a.p_turnaround_days, updated_at: now() });
        return json(res, 200, { updatedAt: l.updated_at });
      }
      if (fn === "listing_save_pickup_address") {
        l.address = { street_address: a.p_street, unit: a.p_unit, city: a.p_city, region: a.p_region, google_place_id: a.p_place_id };
        return json(res, 200, { ok: true });
      }
      if (fn === "listing_save_bidding") {
        if (l.status !== "published") return json(res, 400, pgError("not_published"));
        if (!a.p_enabled) {
          l.bidding_enabled = false;
          l.openAuction = false;
          return json(res, 200, { updatedAt: l.updated_at, biddingEnabled: false });
        }
        if (a.p_start_date < daysFromNow(OWNER_BIDDING_MIN_START_DAYS)) return json(res, 400, pgError("start_too_soon"));
        const daily = l.pricing?.daily_rate_cents ?? 2500;
        const floor = Math.round((daily * 7000) / 10000);
        const cap = Math.round((daily * 13000) / 10000);
        if (a.p_min_bid_cents != null && (a.p_min_bid_cents < floor || a.p_min_bid_cents > cap))
          return json(res, 400, pgError("invalid_min_bid"));
        const t = Date.now();
        const ends = Date.parse(`${a.p_start_date}T00:00:00Z`) - 24 * 3_600_000;
        state.auctions.push({
          id: randomUUID(), listingId: l.id, startDate: a.p_start_date, endDate: a.p_end_date,
          startingPriceCents: a.p_min_bid_cents ?? floor, floorCents: floor, capCents: cap,
          startsAt: t - 1000, endsAt: ends, originalEndsAt: ends, status: "open", bids: [], offers: [],
        });
        Object.assign(l, { bidding_enabled: true, openAuction: true, updated_at: now() });
        return json(res, 200, { updatedAt: l.updated_at, biddingEnabled: true });
      }
      if (fn === "listing_reopen") {
        if (l.status !== "closed") return json(res, 400, pgError("not_closed"));
        const length = Math.round((Date.parse(l.closes_on) - Date.parse(l.opens_on)) / 86_400_000);
        Object.assign(l, { status: "published", opens_on: daysFromNow(0), closes_on: daysFromNow(length), updated_at: now() });
        return json(res, 200, { status: "published", opensOn: l.opens_on, closesOn: l.closes_on });
      }
      if (fn === "listing_publish") {
        // Publishing never waits for payout setup; the live screen offers it afterwards.
        const t = tier(l.item_value_cents);
        l.status = t.outcome === "review" ? "pending_review" : "published";
        const payouts = state.owner.payouts.get(ownerUser.id);
        return json(res, 200, {
          status: l.status, outcome: t.outcome, tierLabel: t.label,
          payoutsReady: Boolean(payouts?.details_submitted && payouts.payouts_enabled),
        });
      }
      if (fn === "listing_delete_draft") {
        if (l.status !== "draft") return json(res, 400, pgError("not_draft"));
        state.owner.listings.delete(l.id);
        state.owner.deleted.push(l.id);
        return json(res, 200, { deleted: true, objects: [] });
      }
      if (fn === "listing_archive") {
        if (l.upcoming > 0) return json(res, 400, pgError("has_upcoming_bookings"));
        if (l.openAuction) return json(res, 400, pgError("auction_open"));
        l.status = "archived";
        return json(res, 200, { status: "archived" });
      }
      if (fn === "listing_set_paused") {
        l.status = a.p_paused ? "paused" : "published";
        return json(res, 200, { status: l.status });
      }
    }

    if (p === "/rest/v1/zip_centroids") {
      const zip = (url.searchParams.get("zip") ?? "").replace(/^eq\./, "");
      return json(res, 200, ZIPS[zip] ? [{ zip, ...ZIPS[zip] }] : []);
    }

    if (p === "/rest/v1/saved_listings") {
      const user = bearerUser(req);
      if (!user)
        return json(res, 401, {
          code: "42501",
          message: "permission denied for table saved_listings",
        });
      const mine = state.saved.get(user.id) ?? new Set();
      state.saved.set(user.id, mine);
      if (req.method === "GET")
        return json(
          res,
          200,
          [...mine].map((listing_id) => ({ listing_id })),
        );
      if (req.method === "POST") {
        const rows = [].concat(body());
        for (const r of rows) {
          if (r.user_id !== user.id)
            return json(res, 403, {
              code: "42501",
              message: "new row violates row-level security policy",
            });
          mine.add(r.listing_id);
        }
        return json(res, 201, undefined);
      }
      if (req.method === "DELETE") {
        const id = (url.searchParams.get("listing_id") ?? "").replace(/^eq\./, "");
        mine.delete(id);
        return json(res, 204, undefined);
      }
    }

    // ---------------- Storage ----------------
    // Listing photos: accept uploads from the signed-in owner; downloads (the AI route) get the stored bytes.
    const photoObj = /^\/storage\/v1\/object\/(?:authenticated\/)?listing-photos\/(.+)$/.exec(p);
    if (photoObj && bearerUser(req)) {
      const key = `listing-photos/${decodeURIComponent(photoObj[1])}`;
      if (req.method === "POST" || req.method === "PUT") {
        state.objects.set(key, filePart(raw, req.headers["content-type"]));
        return json(res, 200, { Key: key, Id: randomUUID() });
      }
      const obj = state.objects.get(key);
      if (!obj) return json(res, 404, { message: "Object not found" });
      res.writeHead(200, { "content-type": obj.type ?? "image/webp" });
      return res.end(obj.bytes);
    }
    const privateUpload = /^\/storage\/v1\/object\/(handoff-photos|claim-evidence)\/(.+)$/.exec(p);
    if (privateUpload && (req.method === "POST" || req.method === "PUT")) {
      if (!bearerUser(req)) return json(res, 403, { statusCode: "403", error: "Unauthorized", message: "denied" });
      const key = `${privateUpload[1]}/${decodeURIComponent(privateUpload[2])}`;
      state.objects.set(key, filePart(raw, req.headers["content-type"]));
      return json(res, 200, { Key: key, Id: randomUUID() });
    }
    const upload = /^\/storage\/v1\/object\/(avatars)\/(.+)$/.exec(p);
    if (upload && (req.method === "POST" || req.method === "PUT")) {
      const user = bearerUser(req);
      const path = decodeURIComponent(upload[2]);
      if (!user || path.split("/")[0] !== user.id) {
        return json(res, 403, {
          statusCode: "403",
          error: "Unauthorized",
          message: "new row violates row-level security policy",
        });
      }
      state.objects.set(`avatars/${path}`, filePart(raw, req.headers["content-type"]));
      return json(res, 200, { Key: `avatars/${path}`, Id: randomUUID() });
    }
    const pub = /^\/storage\/v1\/object\/public\/(avatars\/.+)$/.exec(p);
    if (pub) {
      const obj = state.objects.get(decodeURIComponent(pub[1]));
      if (!obj) return json(res, 404, { message: "Object not found" });
      res.writeHead(200, { "content-type": obj.type });
      return res.end(obj.bytes);
    }

    return json(res, 404, { message: `mock: no route for ${req.method} ${p}` });
  } catch (err) {
    console.error("[mock-supabase]", err);
    return json(res, 500, { message: String(err) });
  }
});

// Idle Realtime: accepts /realtime/v1/websocket, acks joins and heartbeats, never pushes events.
// MOCK_REALTIME=down refuses the upgrade so one spec can prove navigation works without it.
function wsFrame(text) {
  const p = Buffer.from(text);
  const head =
    p.length < 126
      ? Buffer.from([0x81, p.length])
      : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]);
  return Buffer.concat([head, p]);
}
server.on("upgrade", (req, socket) => {
  const key = req.headers["sec-websocket-key"];
  if (!String(req.url).startsWith("/realtime/") || !key || process.env.MOCK_REALTIME === "down") {
    socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
    return;
  }
  const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const reply = (ref, joinRef, topic, event) =>
    wsFrame(JSON.stringify([joinRef ?? null, ref, topic, "phx_reply", { status: "ok", response: event === "phx_join" ? { postgres_changes: [] } : {} }]));
  socket.on("data", (buf) => {
    // Client frames are masked, text, and small; ignore anything else (close, ping).
    let i = 0;
    while (i + 6 <= buf.length) {
      const op = buf[i] & 15;
      let len = buf[i + 1] & 127;
      let off = i + 2;
      if (len === 126) { len = buf.readUInt16BE(off); off += 2; }
      else if (len === 127) return;
      const mask = buf.subarray(off, off + 4);
      off += 4;
      const body = Buffer.from(buf.subarray(off, off + len));
      for (let k = 0; k < body.length; k++) body[k] ^= mask[k % 4];
      i = off + len;
      if (op === 8) return void socket.end();
      if (op !== 1) continue;
      try {
        const m = JSON.parse(body.toString());
        const [joinRef, ref, topic, event] = Array.isArray(m) ? m : [m.join_ref, m.ref, m.topic, m.event];
        if (event === "phx_join" || event === "heartbeat") {
          if (Array.isArray(m)) socket.write(reply(ref, joinRef, topic, event));
          else socket.write(wsFrame(JSON.stringify({ topic, event: "phx_reply", ref, join_ref: joinRef, payload: { status: "ok", response: event === "phx_join" ? { postgres_changes: [] } : {} } })));
        }
      } catch {}
    }
  });
  socket.on("error", () => {});
});

server.listen(PORT, "127.0.0.1", () => console.log(`[mock-supabase] listening on ${PORT}`));
