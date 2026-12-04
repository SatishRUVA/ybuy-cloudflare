import { mergeRecent, parsePlaces, recentChips, recordRecent, type Place } from "./places";

const dallas: Place = { city: "Dallas", zip: "75201" };
const coppell: Place = { city: "Coppell", zip: "75019" };
const irving: Place = { city: "Irving", zip: "75038" };
const omaha: Place = { city: "Omaha", zip: "68102" };

describe("recent places", () => {
  it("keeps at most the configured number, newest first", () => {
    let list: Place[] = [];
    for (const p of [dallas, coppell, irving, omaha]) list = recordRecent(list, p, "selected", 3);
    expect(list).toEqual([omaha, irving, coppell]);
  });

  it("dedupes by ZIP, moving a repeated place to the front with its newest city name", () => {
    const list = recordRecent([coppell, dallas], { city: "Downtown Dallas", zip: "75201" }, "zip", 3);
    expect(list).toEqual([{ city: "Downtown Dallas", zip: "75201" }, coppell]);
  });

  it("never records the IP guess, the default market or a confirmation", () => {
    for (const source of ["ip", "default", "confirm", "saved"] as const) {
      expect(recordRecent([dallas], irving, source, 3)).toEqual([dallas]);
    }
    expect(recordRecent([dallas], irving, "gps", 3)).toEqual([irving, dallas]);
  });

  it("merges signed-out places in front of saved ones on sign-in", () => {
    expect(mergeRecent([irving, dallas], [dallas, coppell, omaha], 3)).toEqual([irving, dallas, coppell]);
    expect(mergeRecent([], [coppell], 3)).toEqual([coppell]);
  });

  it("hides the current place from the chips", () => {
    expect(recentChips([irving, dallas], irving)).toEqual([dallas]);
    expect(recentChips([irving], null)).toEqual([irving]);
  });

  it("drops malformed cookie entries", () => {
    expect(parsePlaces('[{"city":"Dallas","zip":"75201"},{"zip":"7520"},{"city":"X"},{"zip":"75019"}]')).toEqual([
      dallas,
      { city: null, zip: "75019" },
    ]);
    expect(parsePlaces("not json")).toEqual([]);
  });
});
