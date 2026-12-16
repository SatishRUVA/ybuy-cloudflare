import { bottomNav, isActive, primaryNav, showsBottomNav, withModeHome } from "./nav-config";

const byLabel = (label: string) => {
  const item = [...primaryNav, ...bottomNav].find((i) => i.label === label);
  if (!item) throw new Error(label);
  return item;
};

describe("nav-config", () => {
  it("marks Explore active on search and listing pages", () => {
    expect(isActive("/", byLabel("Explore"))).toBe(true);
    expect(isActive("/search", byLabel("Explore"))).toBe(true);
    expect(isActive("/listings/abc", byLabel("Explore"))).toBe(true);
    expect(isActive("/requests", byLabel("Explore"))).toBe(true);
    expect(isActive("/wishlist", byLabel("Explore"))).toBe(true);
    expect(isActive("/bids", byLabel("Explore"))).toBe(false);
  });

  it("uses the requested navigation destinations", () => {
    expect(primaryNav.map((item) => item.label)).toEqual(["Explore", "Live bids", "Activity", "Messages"]);
    expect(bottomNav.map((item) => item.label)).toEqual(["Explore", "Bids", "Activity", "Messages", "Account"]);
  });

  it("does not treat prefix collisions as active", () => {
    expect(isActive("/messages-old", byLabel("Messages"))).toBe(false);
    expect(isActive("/messages/thread", byLabel("Messages"))).toBe(true);
  });

  it("does not select Activity in the listing wizard", () => {
    expect(isActive("/owner/listings/new/pricing", byLabel("Activity"))).toBe(false);
    expect(isActive("/owner", byLabel("Activity"))).toBe(true);
  });

  it("hides the bottom nav where a sticky action bar is used", () => {
    expect(showsBottomNav("/")).toBe(true);
    expect(showsBottomNav("/listings/abc")).toBe(false);
    expect(showsBottomNav("/listings/abc/bid")).toBe(false);
    expect(showsBottomNav("/book/abc/review")).toBe(false);
    expect(showsBottomNav("/owner/listings/new/photos")).toBe(false);
    expect(showsBottomNav("/messages")).toBe(true);
    expect(showsBottomNav("/messages/t1")).toBe(false);
  });

  it("points Activity at the shared overview in either mode", () => {
    const owning = withModeHome(primaryNav, "owning").find((i) => i.label === "Activity");
    const renting = withModeHome(primaryNav, "renting").find((i) => i.label === "Activity");
    expect(owning?.href).toBe("/activity");
    expect(renting?.href).toBe("/activity");
    expect(owning && isActive("/activity", owning)).toBe(true);
    expect(owning && isActive("/owner/listings/new/photos", owning)).toBe(false);
  });
});
