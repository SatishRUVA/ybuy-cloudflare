// Real-environment test accounts: `pnpm seed:testusers` (idempotent). Uses the service role, the
// Stripe TEST key and the running dev server (`pnpm dev`) so bookings, checkout, holds and
// handoffs go through the app's own server flow. Never prints keys.
//   node --env-file=.env.local scripts/seed/test-users.mjs [--skip-bookings]
import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { readFileSync } from "node:fs";
import { CATEGORIES, buildListings } from "./data.mjs";
import { seedAvatars, seedListingPhotos } from "./images.mjs";

const { accounts } = JSON.parse(readFileSync(new URL("./test-users.json", import.meta.url), "utf8"));
const env = process.env;
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

// ---- Guards -------------------------------------------------------------------------------
if (env.NODE_ENV === "production") fail("Refusing to run with NODE_ENV=production.");
const url = env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if (!url || !serviceKey || !anonKey) fail("Set the Supabase URL and keys in .env.local.");
if (!env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) fail("STRIPE_SECRET_KEY is not a test key (sk_test_...).");
const site = (env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
if (!["localhost", "127.0.0.1"].includes(new URL(site).hostname)) fail("NEXT_PUBLIC_SITE_URL must be localhost.");
// Where the running app listens, if not at the site URL (e.g. port 3001 when 3000 is taken).
const appUrl = (env.SEED_APP_URL ?? site).replace(/\/$/, "");
const ref = new URL(url).hostname.split(".")[0];
const autoPay = process.argv.includes("--auto-pay");
const pendingPayments = [];
const skipBookings = process.argv.includes("--skip-bookings");

const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const db = createClient(url, serviceKey, opts);
const stripe = new Stripe(env.STRIPE_SECRET_KEY);
const ok = ({ error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
};
const log = (msg) => console.log(msg);
const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

// ---- 1. Users and profiles ----------------------------------------------------------------
const users = {};
async function ensureUser(a) {
  const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
  let user = data?.users.find((u) => u.email === a.email);
  if (!user) {
    const created = await db.auth.admin.createUser({
      email: a.email,
      email_confirm: true,
      user_metadata: { given_name: a.first, family_name: a.last },
    });
    ok(created, `create ${a.email}`);
    user = created.data.user;
  }
  const owner = a.role === "owner";
  ok(
    await db
      .from("profiles")
      .update({
        first_name: a.first,
        last_name: a.last,
        city: "Omaha",
        postal_code: a.zip,
        intended_use: owner ? (a.key === "owner1" ? "both" : "owning") : "renting",
        active_mode: owner ? "owning" : "renting",
        accepted_terms_version: "2026-11",
      })
      .eq("id", user.id),
    `profile ${a.email}`,
  );
  users[a.key] = { ...a, id: user.id };
}
for (const a of accounts) await ensureUser(a);
log(`Users: ${accounts.length} ready (@ybuy.test).`);

// ---- 2. Stripe Connect (owners) -----------------------------------------------------------
const onboardingLinks = [];
const connectErrors = new Set();
for (const a of accounts.filter((x) => x.role === "owner")) {
  const u = users[a.key];
  let { data: acct } = await db.rpc("payout_account_for", { p_owner: u.id });
  if (!acct) {
    let created;
    try {
      created = await stripe.v2.core.accounts.create(
        {
          contact_email: a.email,
          display_name: `${a.first} ${a.last}`,
          dashboard: "express",
          identity: {
            country: "us",
            entity_type: "individual",
            individual: { given_name: a.first, surname: a.last, email: a.email, address: { country: "us", city: "Omaha", postal_code: a.zip } },
          },
          defaults: {
            responsibilities: { fees_collector: "application", losses_collector: "application" },
            profile: { product_description: "Peer-to-peer rental of personal equipment through the YBuy marketplace." },
          },
          configuration: { recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } } },
          metadata: { owner_id: u.id },
        },
        { idempotencyKey: `connect-account:${u.id}` },
      );
    } catch (err) {
      connectErrors.add(String(err.message).slice(0, 160));
      u.payoutsEnabled = false;
      continue;
    }
    ok(await db.rpc("record_payout_account", { p_owner: u.id, p_account_id: created.id }), "record account");
    acct = { accountId: created.id };
  }
  const live = await stripe.accounts.retrieve(acct.accountId);
  ok(
    await db.rpc("apply_connect_account_update", {
      p_account_id: live.id,
      p_details_submitted: live.details_submitted ?? false,
      p_payouts_enabled: live.payouts_enabled ?? false,
      p_charges_enabled: live.charges_enabled ?? false,
      p_requirements_due: live.requirements?.currently_due ?? [],
      p_observed_at: new Date().toISOString(),
    }),
    "sync account",
  );
  u.payoutsEnabled = Boolean(live.details_submitted && live.payouts_enabled);
  // Owner 2 stays un-onboarded on purpose (payouts disabled, listings paused).
  if (!u.payoutsEnabled && a.key !== "owner2") {
    const link = await stripe.accountLinks.create({
      account: live.id,
      type: "account_onboarding",
      refresh_url: `${site}/owner/connect/refresh`,
      return_url: `${site}/owner/connect/return`,
      collection_options: { fields: "currently_due", future_requirements: "omit" },
    });
    onboardingLinks.push([`${a.first} ${a.last} (${a.email})`, link.url]);
  }
}
for (const e of connectErrors) log(`! Connect account creation failed: ${e}`);
log(`Connect: ${Object.values(users).filter((u) => u.role === "owner" && u.payoutsEnabled).length}/5 owners have payouts enabled.`);

// ---- 3. Listings --------------------------------------------------------------------------
const { data: cats, error: catErr } = await db.from("categories").select("id, slug");
ok({ error: catErr }, "categories");
const catId = Object.fromEntries(cats.map((c) => [c.slug, c.id]));
const missingCats = CATEGORIES.filter((c) => !catId[c.slug]);
if (missingCats.length) fail("Categories missing; run migrations first.");

const ownerKeys = ["owner1", "owner2", "owner3", "owner4", "owner5"];
const rows = buildListings(
  ownerKeys.map((k) => users[k].id),
  catId,
);
const owned = (k) => rows.filter((r) => r.listing.owner_id === users[k].id);
const plan = [];
for (const r of owned("owner1")) plan.push({ ...r, status: "published" });
for (const r of owned("owner2").slice(0, 3)) plan.push({ ...r, status: users.owner2.payoutsEnabled ? "published" : "paused" });
for (const r of owned("owner3").slice(0, 2)) plan.push({ ...r, status: "draft" });
const pendingBase = owned("owner4")[0];
plan.push({
  ...pendingBase,
  status: "pending_review",
  listing: { ...pendingBase.listing, title: "Cinema camera package (body, lenses, rig)", item_value_cents: 350_000 },
});
for (const r of owned("owner5").slice(0, 4)) plan.push({ ...r, status: "published" });

for (const r of plan) {
  const id = r.listing.id;
  const { data: existing } = await db.from("listings").select("status").eq("id", id).maybeSingle();
  // Keep a state that already moved on (e.g. a listing resumed after onboarding).
  const status = existing && existing.status !== r.status && r.status === "paused" && users.owner2.payoutsEnabled ? existing.status : r.status;
  ok(await db.from("listings").upsert({ ...r.listing, status }), `listing ${id}`);
  ok(await db.from("listing_private_address").upsert(r.address), `address ${id}`);
  ok(await db.from("listing_pricing").upsert(r.pricing), `pricing ${id}`);
  ok(await db.from("listing_discount_tiers").upsert(r.discounts), `discounts ${id}`);
  ok(await db.from("listing_handoff").upsert(r.handoff), `handoff ${id}`);
}
log(`Listings: ${plan.length} upserted.`);

// Real images: listing photos (Pexels, credits in docs/test-image-credits.md) and initials avatars.
const indexById = new Map(rows.map((r, i) => [r.listing.id, i]));
await seedListingPhotos(
  db,
  plan.map((r) => ({ index: indexById.get(r.listing.id), listing: { id: r.listing.id, owner_id: r.listing.owner_id, title: r.listing.title } })),
  log,
);
await seedAvatars(db, Object.values(users), log);

// ---- Sessions (for acting as a user) -------------------------------------------------------
const sessions = {};
async function sessionFor(key) {
  if (sessions[key]) return sessions[key];
  const link = await db.auth.admin.generateLink({ type: "magiclink", email: users[key].email });
  ok(link, `link ${key}`);
  const anon = createClient(url, anonKey, opts);
  const verified = await anon.auth.verifyOtp({ token_hash: link.data.properties.hashed_token, type: "magiclink" });
  ok(verified, `verify ${key}`);
  const session = verified.data.session;
  const name = `sb-${ref}-auth-token`;
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  const chunks = value.match(/.{1,3180}/g);
  const cookie = chunks.length === 1 ? `${name}=${value}` : chunks.map((c, i) => `${name}.${i}=${c}`).join("; ");
  return (sessions[key] = { client: anon, cookie });
}
const as = async (key) => (await sessionFor(key)).client;
async function api(key, method, path, body) {
  const { cookie } = await sessionFor(key);
  const res = await fetch(`${appUrl}${path}`, {
    method,
    headers: { cookie, origin: site, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text.slice(0, 200)}`);
  return json;
}
const cron = async (name) => {
  const res = await fetch(`${appUrl}/api/cron/${name}`, { method: "POST", headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
  if (!res.ok) throw new Error(`cron ${name} -> ${res.status}`);
};

// ---- Auction (owner 5) --------------------------------------------------------------------
{
  const auctionListing = owned("owner5").find((r) => r.listing.bidding_enabled && r.listing.id);
  if (auctionListing) {
    const id = auctionListing.listing.id;
    const { data: open } = await db.from("auctions").select("id").eq("listing_id", id).in("status", ["open", "offered"]);
    if (!open?.length) {
      const owner = await as("owner5");
      const { error } = await owner.rpc("create_auction", {
        target: id,
        p_start_date: day(6),
        p_end_date: day(8),
        p_quantity: 1,
        p_starting_price_cents: auctionListing.pricing.daily_rate_cents,
        p_starts_at: ago(1),
        p_ends_at: new Date(Date.now() + 2 * 86_400_000).toISOString(),
        p_pickup_cutoff: new Date(Date.now() + 4 * 86_400_000).toISOString(),
      });
      if (error) log(`! auction not created: ${error.message}`);
      else log("Auction: live on owner 5's bidding listing.");
    }
    const { data: a } = await db.from("auctions").select("id").eq("listing_id", id).eq("status", "open").maybeSingle();
    if (a) {
      const { count } = await db.from("bids").select("id", { count: "exact", head: true }).eq("auction_id", a.id);
      if (!count) {
        const bidder = await as("renter1");
        const { error } = await bidder.rpc("place_bid", { target: a.id, p_amount_cents: auctionListing.pricing.daily_rate_cents + 500 });
        if (error) log(`! bid not placed: ${error.message}`);
      }
    }
  }
}

// ---- 4. Renter scenarios ------------------------------------------------------------------
async function reachable() {
  try {
    await fetch(appUrl, { method: "HEAD", signal: AbortSignal.timeout(90000) });
    return true;
  } catch {
    return false;
  }
}

async function payByCheckout(key, bookingId) {
  const settled = async () => {
    await cron("reconcile-payments").catch(() => {});
    const { data } = await db.from("bookings").select("status").eq("id", bookingId).single();
    return data.status !== "pending_payment";
  };
  if (await settled()) return true;
  const { url: checkoutUrl } = await api(key, "POST", `/api/bookings/${bookingId}/checkout`);
  let clicked = false;
  if (autoPay) {
    // Stripe's hosted page may block headless browsers; if so this falls through to the manual link.
    try {
      const { chromium } = await import("@playwright/test");
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.goto(checkoutUrl, { waitUntil: "domcontentloaded" });
        await page.fill("#cardNumber", "4242424242424242", { timeout: 20_000 });
        await page.fill("#cardExpiry", "1230");
        await page.fill("#cardCvc", "123");
        await page.fill("#billingName", `${users[key].first} ${users[key].last}`).catch(() => {});
        await page.fill("#billingPostalCode", users[key].zip).catch(() => {});
        await page.locator(".SubmitButton").click();
        await page.waitForURL((u) => u.href.startsWith(site), { timeout: 60_000 });
        clicked = true;
      } finally {
        await browser.close();
      }
    } catch {
      /* fall back to the manual link */
    }
  }
  if (clicked) {
    for (let i = 0; i < 10; i += 1) {
      if (await settled()) return true;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  pendingPayments.push([`${users[key].first} ${users[key].last}`, checkoutUrl]);
  return false;
}

async function book(renterKey, listingIdx, startOffset, endOffset) {
  const listing = rows[listingIdx].listing;
  // Unpaid holds from an earlier run that have lapsed become "expired" so a fresh booking can be made.
  await db.rpc("expire_stale_bookings", { target: listing.id });
  const { data: existing } = await db
    .from("bookings")
    .select("id, status")
    .eq("renter_id", users[renterKey].id)
    .eq("listing_id", listing.id)
    .not("status", "in", "(cancelled,expired)")
    .limit(1);
  if (existing?.length && existing[0].status !== "pending_payment") {
    return { id: existing[0].id, status: existing[0].status, reused: true };
  }
  if (existing?.length) {
    // Left unpaid by an earlier run: pay it now.
    const paid = await payByCheckout(renterKey, existing[0].id);
    const { data } = await db.from("bookings").select("status").eq("id", existing[0].id).single();
    return { id: existing[0].id, status: data.status, paid };
  }
  const res = await api(renterKey, "POST", "/api/bookings", {
    listingId: listing.id,
    startDate: day(startOffset),
    endDate: day(endOffset),
    quantity: 1,
    handoff: "pickup",
  });
  const booking = res.booking ?? res;
  const paid = await payByCheckout(renterKey, booking.id);
  const { data } = await db.from("bookings").select("status").eq("id", booking.id).single();
  return { id: booking.id, status: data.status, paid };
}

const setWindow = async (bookingId, leg, startMin, endMin) =>
  ok(
    await db
      .from("booking_legs")
      .update({ window_start: ago(-startMin), window_end: ago(-endMin) })
      .eq("booking_id", bookingId)
      .eq("leg", leg),
    `window ${leg}`,
  );
const advance = async () => ok(await db.rpc("advance_booking_states"), "advance");
const statusOf = async (id) => (await db.from("bookings").select("status").eq("id", id).single()).data.status;

async function legOf(bookingId, leg) {
  const { data } = await db.from("booking_legs").select("id, giver_id").eq("booking_id", bookingId).eq("leg", leg).single();
  return data;
}

/** Real PIN handover: receiver shows the PIN, giver enters it (both through the app's API). */
async function handover(bookingId, leg, giverKey, receiverKey) {
  const l = await legOf(bookingId, leg);
  const { pin } = await api(receiverKey, "POST", `/api/bookings/${bookingId}/legs/${l.id}/pin`);
  return api(giverKey, "POST", `/api/bookings/${bookingId}/legs/${l.id}/verify`, { pin });
}

async function toReady(bookingId) {
  await setWindow(bookingId, "pickup", -5, 55);
  for (let i = 0; i < 6; i += 1) {
    await cron("holds").catch((e) => log(`! ${e.message}`));
    if ((await statusOf(bookingId)) === "ready") return true;
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

async function activeRental(renterKey, listingIdx, finish) {
  const b = await book(renterKey, listingIdx, 0, 2);
  if (b.reused && !["confirmed", "ready"].includes(b.status)) return b;
  if (!b.paid && !b.reused) return b;
  if ((await statusOf(b.id)) === "confirmed" && !(await toReady(b.id))) return { ...b, note: "hold not authorized" };
  const ownerKey = ownerOf(listingIdx);
  if ((await statusOf(b.id)) === "ready") await handover(b.id, "pickup", ownerKey, renterKey);
  await setWindow(b.id, "return", -5, 55);
  await advance();
  if (finish && (await statusOf(b.id)) === "return_due") {
    await handover(b.id, "return", renterKey, ownerKey);
    ok(await db.from("bookings").update({ review_ends_at: ago(5) }).eq("id", b.id), "review window");
    await advance();
  }
  return { ...b, status: await statusOf(b.id) };
}
const ownerOf = (idx) => ownerKeys.find((k) => users[k].id === rows[idx].listing.owner_id);

if (skipBookings || !(await reachable())) {
  log(skipBookings ? "Bookings skipped (--skip-bookings)." : `! Dev server not reachable at ${appUrl}: start \`pnpm dev\`, then re-run to create bookings.`);
} else {
  const result = {};
  // Owner 1's published items are indexes 0, 5, 10, ...; owner 5's start at 4.
  const step = async (name, fn) => {
    try {
      return (result[name] = await fn());
    } catch (err) {
      log(`! ${name}: ${String(err.message).slice(0, 300)}`);
      return (result[name] = { status: "error" });
    }
  };
  await step("renter1", () => book("renter1", 0, 7, 9));
  await step("renter2", () => activeRental("renter2", 5, false));
  await step("renter3", () => activeRental("renter3", 10, true));
  const r4 = await step("renter4", () => activeRental("renter4", 15, true));
  if (r4.status === "completed" || r4.status === "owner_review") {
    const { data: has } = await db.from("renter_balances").select("id").eq("renter_id", users.renter4.id).limit(1);
    if (!has?.length) {
      const charge = await db
        .from("booking_charges")
        .insert({ booking_id: r4.id, kind: "late_fee", amount_cents: 2500, status: "moved_to_balance", settled_at: new Date().toISOString() })
        .select("id")
        .single();
      ok(charge, "late fee charge");
      ok(
        await db.from("renter_balances").insert({
          renter_id: users.renter4.id,
          booking_id: r4.id,
          booking_charge_id: charge.data.id,
          owner_id: users.owner1.id,
          kind: "late_fee",
          amount_cents: 2500,
          remaining_cents: 2500,
        }),
        "renter balance",
      );
    }
  }
  // Owner 1 also rents: books owner 5's tent (index 4) two weeks out.
  await step("owner1AsRenter", () => book("owner1", 4, 14, 16));
  for (const [k, v] of Object.entries(result)) log(`Booking ${k}: ${v.status}${v.note ? ` (${v.note})` : ""}`);
}

if (pendingPayments.length) {
  log("\nPay these Checkout links with test card 4242 4242 4242 4242 (any future date, any CVC), then re-run this script:");
  for (const [who, link] of pendingPayments) log(`  ${who}: ${link}`);
}
// ---- Summary ------------------------------------------------------------------------------
if (onboardingLinks.length) {
  log("\nFinish Stripe Connect onboarding (test data: any details; SSN 000-00-0000, routing 110000000, account 000123456789), then re-run this script:");
  for (const [who, link] of onboardingLinks) log(`  ${who}\n    ${link}`);
}
log("\nDone. Switch profiles from the header (set ENABLE_DEV_SWITCHER=1). See docs/local-testing.md.");
