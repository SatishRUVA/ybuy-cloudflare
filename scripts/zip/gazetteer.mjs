/**
 * Parses the US Census ZCTA Gazetteer (tab-separated; header row; columns include GEOID,
 * INTPTLAT, INTPTLONG) into {zip, lat, lng} rows. Rows that aren't 5-digit ZIPs with valid
 * coordinates are skipped and counted.
 */
export function parseGazetteer(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const header = (lines.shift() ?? "").split("\t").map((h) => h.trim());
  const zipAt = header.indexOf("GEOID");
  const latAt = header.indexOf("INTPTLAT");
  const lngAt = header.indexOf("INTPTLONG");
  if (zipAt < 0 || latAt < 0 || lngAt < 0) {
    throw new Error(
      "Not a Census ZCTA Gazetteer file: need GEOID, INTPTLAT and INTPTLONG columns.",
    );
  }
  const rows = [];
  let skipped = 0;
  for (const line of lines) {
    const cols = line.split("\t").map((c) => c.trim());
    const zip = cols[zipAt];
    const lat = Number(cols[latAt]);
    const lng = Number(cols[lngAt]);
    const valid =
      /^\d{5}$/.test(zip ?? "") &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      Math.abs(lat) <= 90 &&
      Math.abs(lng) <= 180;
    if (valid) rows.push({ zip, lat, lng });
    else skipped += 1;
  }
  return { rows, skipped };
}
