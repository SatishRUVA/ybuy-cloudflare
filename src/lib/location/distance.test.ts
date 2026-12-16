import { formatMiles, milesBetween } from "./distance";

it("measures miles between two ZIP centroids", () => {
  const omaha = { lat: 41.2589, lng: -95.9784 };
  const lincoln = { lat: 40.7729, lng: -96.6459 };
  expect(milesBetween(omaha, omaha)).toBe(0);
  expect(milesBetween(omaha, lincoln)).toBeGreaterThan(48);
  expect(milesBetween(omaha, lincoln)).toBeLessThan(54);
});

it("formats short and long distances", () => {
  expect(formatMiles(0.4)).toBe("Under 1 mi");
  expect(formatMiles(3.44)).toBe("3.4 mi");
  expect(formatMiles(51.2)).toBe("51 mi");
});
