export const queryKeys = {
  viewer: ["viewer"] as const,
  dashboardBadges: ["dashboard-badges"] as const,
  appConfig: ["app-config"] as const,
  myProfile: ["profile", "me"] as const,
  authUser: ["auth-user"] as const,
  signupReward: (userId: string) => ["signup-reward", userId] as const,
  searchOptions: ["search", "options"] as const,
  search: (query: string) => ["search", "results", query] as const,
  savedListings: ["saved-listings"] as const,
  quote: (req: object) => ["quote", req] as const,
  deliverySlots: (listingId: string, start: string, end: string) =>
    ["delivery-slots", listingId, start, end] as const,
  pickupSlots: (listingId: string, date: string) => ["pickup-slots", listingId, date] as const,
  availability: (listingId: string, quantity: number) =>
    ["availability", listingId, quantity] as const,
  handoff: (bookingId: string) => ["handoff", bookingId] as const,
  bookingStatus: (id: string) => ["booking-status", id] as const,
  auction: (id: string) => ["auction", id] as const,
  liveAuctions: (ids: string) => ["auctions-live", ids] as const,
  auctionQuote: (id: string, req: object) => ["auction-quote", id, req] as const,
};
