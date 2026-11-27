import { describe, expect, it } from "vitest";
import { sectionFilters } from "./sections";

describe("sectionFilters", () => {
  it("sorts Near you by distance and keeps the location", () => {
    expect(sectionFilters("near", { source: "profile", zip: "68132" })).toEqual({
      zip: "68132",
      sort: "distance",
    });
  });
  it("limits Live bidding to bidding listings", () => {
    expect(sectionFilters("bidding", { source: "browser", lat: 41.2, lng: -96 })).toEqual({
      lat: 41.2,
      lng: -96,
      bidding: true,
    });
  });
  it("uses the server default location when none is known", () => {
    expect(sectionFilters("popular", { source: "default" })).toEqual({});
  });
});
