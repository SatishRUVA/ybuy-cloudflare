/** Shared by the server routes and the AddressAutocomplete component. */
export const PLACE_KINDS = ["address", "city", "place"] as const;
/**
 * address: street addresses (pickup, delivery).
 * city: cities and ZIP codes (profile).
 * place: cities, ZIP codes and neighborhoods (search, homepage hero).
 */
export type PlaceKind = (typeof PLACE_KINDS)[number];

export type PlaceSuggestion = { placeId: string; main: string; secondary: string };

export type PlaceDetails = {
  placeId: string;
  street: string;
  city: string;
  state: string;
  zip: string;
  neighborhood: string;
  /** Advisory: is the point inside the listing's delivery radius? null = not asked or unknown. */
  withinDeliveryArea: boolean | null;
};
