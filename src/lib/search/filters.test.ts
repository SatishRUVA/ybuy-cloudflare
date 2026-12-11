import { describe, expect, it } from "vitest";
import {
  activeFilterCount,
  distanceOptions,
  parseFilters,
  parseFiltersStrict,
  toSearchString,
} from "./filters";
import { buildRpcArgs } from "./service";

const p = (qs: string) => new URLSearchParams(qs);

describe("distanceOptions", () => {
  it("offers the requested radii plus Any distance at the configured maximum", () => {
    expect(distanceOptions(100)).toEqual([
      { value: "5", label: "Within 5 miles" },
      { value: "10", label: "Within 10 miles" },
      { value: "25", label: "Within 25 miles" },
      { value: "50", label: "Within 50 miles" },
      { value: "100", label: "Any distance" },
    ]);
  });

  it("never offers a radius above the configured maximum", () => {
    expect(distanceOptions(25)).toEqual([
      { value: "5", label: "Within 5 miles" },
      { value: "10", label: "Within 10 miles" },
      { value: "25", label: "Any distance" },
    ]);
  });
});

describe("parseFilters (lenient, page URL)", () => {
  it("reads every filter", () => {
    expect(
      parseFilters(
        p(
          "q=drill&lat=41.2&lng=-95.9&from=2027-03-01&to=2027-03-03&min=5&max=40&dist=10&cat=tools&delivery=1&bidding=1&sort=price_asc&page=2&view=map",
        ),
      ),
    ).toEqual({
      q: "drill",
      lat: 41.2,
      lng: -95.9,
      from: "2027-03-01",
      to: "2027-03-03",
      min: 5,
      max: 40,
      dist: 10,
      cat: "tools",
      delivery: true,
      bidding: true,
      sort: "price_asc",
      page: 2,
      view: "map",
    });
  });

  it("drops bad or inconsistent values instead of failing", () => {
    expect(parseFilters(p("zip=6813&lat=41.2&lng=-95.9&zip=68132"))).toEqual({
      lat: 41.2,
      lng: -95.9,
    });
    expect(parseFilters(p("zip=68132"))).toEqual({ zip: "68132" });
    expect(
      parseFilters(p("sort=bogus&page=0&min=abc&from=2027-03-05&to=2027-03-01&lat=41")),
    ).toEqual({});
    expect(parseFilters(p("min=50&max=10"))).toEqual({ max: 10 });
    expect(parseFilters(p("delivery=0"))).toEqual({});
  });
});

describe("parseFiltersStrict (endpoint)", () => {
  it("accepts a valid query", () => {
    expect(parseFiltersStrict(p("q=tent&dist=5&max=20&sort=rating")).ok).toBe(true);
  });

  it.each([
    "sort=bogus",
    "page=0",
    "dist=-1",
    "from=2027-03-01",
    "lat=41",
    "min=9&max=1",
    "from=2027-03-05&to=2027-03-01",
    "cat=Bad%20Slug",
  ])("rejects %s", (qs) => {
    expect(parseFiltersStrict(p(qs)).ok).toBe(false);
  });
});

describe("toSearchString", () => {
  it("round-trips and omits defaults", () => {
    const f = parseFilters(p("cat=tools&sort=relevance&page=1&view=list&delivery=1&q=a%20b"));
    expect(toSearchString(f)).toBe("q=a+b&cat=tools&delivery=1");
    expect(parseFilters(p(toSearchString(f)))).toEqual({ q: "a b", cat: "tools", delivery: true });
  });

  it("round-trips top-rated sorting with price and distance filters", () => {
    const filters = parseFilters(p("max=20&dist=25&sort=rating"));
    expect(filters).toEqual({ max: 20, dist: 25, sort: "rating" });
    expect(toSearchString(filters)).toBe("max=20&dist=25&sort=rating");
  });
});

describe("activeFilterCount", () => {
  it("counts filters, not sort/page/view/text", () => {
    expect(activeFilterCount({ q: "x", sort: "newest", page: 3, view: "map" })).toBe(0);
    expect(
      activeFilterCount({
        from: "2027-01-01",
        to: "2027-01-02",
        max: 20,
        cat: "tools",
        delivery: true,
      }),
    ).toBe(4);
  });
});

describe("buildRpcArgs", () => {
  it("converts dollars to cents and fills defaults", () => {
    expect(buildRpcArgs({ min: 5, max: 40, dist: 3 })).toMatchObject({
      min_price_cents: 500,
      max_price_cents: 4000,
      radius_miles: 3,
      sort_by: "relevance",
      delivery_only: false,
      bidding_only: false,
      page_number: 1,
      q: null,
    });
  });

  it("passes top-rated sort and server-side max-price and distance filters", () => {
    expect(buildRpcArgs({ max: 20, dist: 25, sort: "rating" })).toMatchObject({
      max_price_cents: 2000,
      radius_miles: 25,
      sort_by: "rating",
    });
  });
});
