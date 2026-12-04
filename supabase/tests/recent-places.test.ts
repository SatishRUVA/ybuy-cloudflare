// @vitest-environment node
import { OTHER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";

/** Location popup: recent places on the profile (city + ZIP, newest first, deduped, capped by config). */
let snapshot: File | Blob;
let t: Db;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});

beforeEach(async () => {
  t = await openDb(snapshot);
  await t.db.exec(`insert into public.zip_centroids (zip, lat, lng) values
    ('75201', 32.79, -96.8), ('75019', 32.96, -96.98), ('75038', 32.87, -96.97), ('68102', 41.26, -95.93)`);
});

afterEach(async () => {
  await t.db.close();
});

const zips = (list: { zip: string }[]) => list.map((p) => p.zip);

it("keeps the newest chosen places first, deduped by ZIP and capped by config", async () => {
  await t.as("authenticated", RENTER);
  for (const [city, zip] of [["Dallas", "75201"], ["Coppell", "75019"], ["Irving", "75038"], ["Dallas", "75201"], ["Omaha", "68102"]]) {
    await t.one("select public.remember_place($1, $2) as r", [city, zip]);
  }
  const list = await t.one<{ city: string; zip: string }[]>("select recent_places as r from public.profiles where id = $1", [RENTER]);
  expect(zips(list)).toEqual(["68102", "75201", "75038"]);
  const profile = await t.one<{ city: string; postal_code: string }>(
    "select row_to_json(p) as r from (select city, postal_code from public.profiles where id = $1) p",
    [RENTER],
  );
  expect(profile).toEqual({ city: "Omaha", postal_code: "68102" });
});

it("a confirmation saves the place without adding a recent one; unknown ZIPs are refused", async () => {
  await t.as("authenticated", RENTER);
  expect(await t.one("select public.remember_place('Irving', '75038', false) as r")).toEqual([]);
  await t.fails("select public.remember_place('Nowhere', '99999')", /unknown zip/);
});

it("merges signed-out places in front of saved ones and clears them", async () => {
  await t.as("authenticated", RENTER);
  await t.one("select public.remember_place('Omaha', '68102') as r");
  const merged = await t.one<{ zip: string }[]>("select public.merge_recent_places($1::jsonb) as r", [
    JSON.stringify([{ city: "Dallas", zip: "75201" }, { city: "Omaha", zip: "68102" }, { zip: "bad" }]),
  ]);
  expect(zips(merged)).toEqual(["75201", "68102"]);
  expect(await t.one("select public.clear_recent_places() as r")).toEqual([]);
  await t.as("authenticated", OTHER);
  const visible = await t.db.query("select recent_places from public.profiles where id = $1", [RENTER]);
  expect(visible.rows).toEqual([]);
});

it("signed-out callers and direct writes are refused", async () => {
  await t.as("anon");
  await t.fails("select public.remember_place('Dallas', '75201')", /permission denied/);
  await t.as("authenticated", RENTER);
  await t.fails(`update public.profiles set recent_places = '[]' where id = '${RENTER}'`, /permission denied/);
});
