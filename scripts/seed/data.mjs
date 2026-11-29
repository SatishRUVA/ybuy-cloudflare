// Dev-only fixtures for the discovery data model: ~30 listings around Omaha, NE.
// Not imported by the app, and never part of a migration or a production build.

export const OWNERS = [
  { email: "seed.owner1@ybuy.test", first: "Maya", last: "Lindqvist" },
  { email: "seed.owner2@ybuy.test", first: "Dre", last: "Whitaker" },
  { email: "seed.owner3@ybuy.test", first: "Sofia", last: "Brandt" },
];

export const CATEGORIES = [
  { slug: "tools", name: "Tools", icon: "wrench" },
  { slug: "outdoors", name: "Outdoors & camping", icon: "tent" },
  { slug: "party", name: "Party & events", icon: "party-popper" },
  { slug: "photo-video", name: "Photo & video", icon: "camera" },
  { slug: "kitchen", name: "Kitchen", icon: "chef-hat" },
  { slug: "sports", name: "Sports & fitness", icon: "dumbbell" },
  { slug: "garden", name: "Garden & yard", icon: "flower-2" },
  { slug: "music", name: "Music & audio", icon: "music" },
];

// Neighbourhood, ZIP, exact coordinates (the database rounds the public copy).
const SPOTS = [
  ["Dundee", "68132", 41.2589, -95.9784],
  ["Benson", "68112", 41.2961, -95.9506],
  ["Midtown", "68131", 41.2636, -95.9487],
  ["Old Market", "68102", 41.2562, -95.9327],
  ["Blackstone", "68131", 41.2605, -95.9561],
  ["Aksarben", "68106", 41.2398, -95.9715],
  ["Elkhorn", "68022", 41.2897, -96.2403],
  ["Millard", "68137", 41.1957, -96.1136],
  ["Bellevue", "68005", 41.1544, -95.9145],
  ["Papillion", "68046", 41.1544, -96.042],
  ["West Omaha", "68154", 41.2655, -96.1226],
  ["Florence", "68112", 41.3358, -95.9506],
];

// [category slug, title, daily rate USD, value USD, delivery, bidding, installation]
const ITEMS = [
  ["tools", "Cordless drill & driver set", 15, 180, false, false, false],
  ["tools", "Pressure washer (2,700 PSI)", 40, 320, true, false, false],
  ["tools", "Tile saw (wet)", 35, 250, true, true, false],
  ["tools", "Extension ladder, 24 ft", 25, 280, true, false, false],
  ["outdoors", "4-person backpacking tent", 20, 240, false, false, false],
  ["outdoors", "Two-person kayak with paddles", 45, 700, true, true, false],
  ["outdoors", "Pop-up canopy, 10x10", 18, 150, true, false, true],
  ["outdoors", "Camp stove and cookware kit", 12, 110, false, false, false],
  ["party", "Folding tables and chairs (8 seats)", 30, 260, true, false, true],
  ["party", "Bounce house, 13x13", 120, 1400, true, true, true],
  ["party", "Karaoke machine with two mics", 35, 300, false, false, false],
  ["party", "Outdoor movie projector and screen", 50, 520, true, true, true],
  ["photo-video", "Mirrorless camera and 24-70mm lens", 75, 1900, false, true, false],
  ["photo-video", "Portable lighting kit (3 lights)", 40, 450, false, false, false],
  ["photo-video", "Drone with 2 batteries", 65, 1100, false, true, false],
  ["kitchen", "Stand mixer (6 qt)", 15, 380, false, false, false],
  ["kitchen", "Commercial coffee urn (100 cup)", 22, 210, true, false, false],
  ["kitchen", "Pasta maker and ravioli set", 10, 90, false, false, false],
  ["sports", "Road bike, size 56", 35, 900, false, true, false],
  ["sports", "Paddleboard, inflatable", 30, 450, true, false, false],
  ["sports", "Squat rack with barbell", 40, 800, true, false, true],
  ["sports", "Pickleball net and paddle set", 14, 160, false, false, false],
  ["garden", "Gas lawn aerator", 55, 600, true, true, false],
  ["garden", "Wood chipper (3 inch)", 85, 1800, true, false, false],
  ["garden", "Garden tiller, rear-tine", 50, 700, true, false, false],
  ["music", "Digital piano, 88 keys", 45, 650, true, false, true],
  ["music", "PA system with two speakers", 60, 800, true, true, true],
  ["music", "Acoustic guitar", 20, 300, false, false, false],
  ["outdoors", "Fire pit table, propane", 28, 350, true, false, false],
  ["tools", "Carpet cleaner (rental grade)", 32, 400, false, false, false],
];

const pad = (n) => String(n).padStart(12, "0");
/** Stable ids so re-running the seed updates rows instead of duplicating them. */
export const listingId = (i) => `5eed0000-0000-4000-8000-${pad(i + 1)}`;

const isoDay = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
/** Demo listings open today for 30 days (the platform maximum, `listing_max_open_days`). */
const SEED_WINDOW = { opens_on: isoDay(0), closes_on: isoDay(29) };

/**
 * Listing-rules states worth seeing in the app, by item index:
 *  - opens next month: published now, shows "Available from <date>" in search;
 *  - closed: its window ended, shown as unavailable with a Reopen button for the owner.
 * (Open for bids is a live auction, created by the seed script that has the owner's session.)
 */
export const SCENARIOS = {
  20: { label: "opens next month", window: { opens_on: isoDay(30), closes_on: isoDay(59) }, status: "published" },
  25: { label: "closed", window: { opens_on: isoDay(-40), closes_on: isoDay(-11) }, status: "closed" },
};

/** Fully shaped rows per listing, ready to upsert. */
export function buildListings(ownerIds, categoryIdBySlug) {
  return ITEMS.map(([slug, title, rate, value, delivery, bidding, install], i) => {
    const [area, zip, lat, lng] = SPOTS[i % SPOTS.length];
    const id = listingId(i);
    const scenario = SCENARIOS[i];
    return {
      listing: {
        id,
        owner_id: ownerIds[i % ownerIds.length],
        category_id: categoryIdBySlug[slug],
        title,
        description: `${title}. Clean, well kept and ready to pick up in ${area}. Ask about longer rentals.`,
        item_value_cents: value * 100,
        status: scenario?.status ?? "published",
        ...(scenario?.window ?? SEED_WINDOW),
        bidding_enabled: bidding,
        approx_area: area,
      },
      address: {
        listing_id: id,
        street_address: `${100 + i * 7} Seed Street`,
        city: "Omaha",
        region: "NE",
        postal_code: zip,
        lat: lat + (i % 5) * 0.0011,
        lng: lng - (i % 4) * 0.0013,
      },
      pricing: { listing_id: id, daily_rate_cents: rate * 100, quantity: i % 7 === 0 ? 2 : 1 },
      discounts: [
        { listing_id: id, min_days: 3, percent_off_bps: 1000 },
        { listing_id: id, min_days: 7, percent_off_bps: 2000 },
      ],
      handoff: {
        listing_id: id,
        pickup_area: `Near ${area}`,
        delivery_enabled: delivery,
        trip_fee_cents: delivery ? 1000 + (i % 4) * 500 : null,
        round_trip_discount_bps: delivery && i % 2 === 0 ? 2500 : null,
        delivery_radius_miles: delivery ? 10 + (i % 3) * 5 : null,
        installation_offered: install,
        installation_fee_cents: install ? 2500 : null,
      },
      photos: [0, 1, 2].map((position) => ({
        listing_id: id,
        position,
        storage_path: `seed/${slug}-${i + 1}-${position + 1}.webp`,
        alt_text: `${title}, photo ${position + 1}`,
      })),
    };
  });
}
