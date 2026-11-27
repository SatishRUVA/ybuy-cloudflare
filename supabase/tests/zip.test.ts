// @vitest-environment node
import { parseGazetteer } from "../../scripts/zip/gazetteer.mjs";

const HEADER = "GEOID\tALAND\tAWATER\tALAND_SQMI\tAWATER_SQMI\tINTPTLAT\tINTPTLONG";

describe("parseGazetteer", () => {
  it("reads ZIP, latitude and longitude, tolerating trailing whitespace and CRLF", () => {
    const text = [
      HEADER,
      "68132\t1\t2\t3\t4\t41.258900\t-95.978400  ",
      "00601\t1\t2\t3\t4\t18.180555\t-66.749961",
    ].join("\r\n");
    expect(parseGazetteer(text)).toEqual({
      rows: [
        { zip: "68132", lat: 41.2589, lng: -95.9784 },
        { zip: "00601", lat: 18.180555, lng: -66.749961 },
      ],
      skipped: 0,
    });
  });

  it("skips malformed rows and counts them", () => {
    const text = [
      HEADER,
      "6813\t1\t2\t3\t4\t41\t-95",
      "68133\t1\t2\t3\t4\tabc\t-95",
      "68134\t1\t2\t3\t4\t99\t-95",
      "68135\t1\t2\t3\t4\t41\t-95",
    ].join("\n");
    const { rows, skipped } = parseGazetteer(text);
    expect(rows.map((r) => r.zip)).toEqual(["68135"]);
    expect(skipped).toBe(3);
  });

  it("rejects files that aren't a ZCTA Gazetteer", () => {
    expect(() => parseGazetteer("a\tb\n1\t2")).toThrow(/Gazetteer/);
  });
});
