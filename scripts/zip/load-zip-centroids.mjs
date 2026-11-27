// Loads the US Census ZCTA Gazetteer into public.zip_centroids.
//   1. Download "ZIP Code Tabulation Areas" from https://www.census.gov/geographies/reference-files/time-series/geo/gazetteer-files.html
//   2. Unzip the .txt, then:  pnpm db:load-zips path/to/2024_Gaz_zcta_national.txt
// Runs with the service-role key from .env.local; works for local and hosted projects. Idempotent.
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { parseGazetteer } from "./gazetteer.mjs";

const file = process.argv[2];
if (!file) throw new Error("Usage: pnpm db:load-zips <path to the Census ZCTA Gazetteer .txt>");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key)
  throw new Error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (.env.local).");

const { rows, skipped } = parseGazetteer(readFileSync(file, "utf8"));
if (rows.length === 0) throw new Error("No ZIP rows found in the file.");

const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const BATCH = 1000;
for (let i = 0; i < rows.length; i += BATCH) {
  const { error } = await db
    .from("zip_centroids")
    .upsert(rows.slice(i, i + BATCH), { onConflict: "zip" });
  if (error) throw new Error(`Batch starting at row ${i}: ${error.message}`);
}
console.log(
  `Loaded ${rows.length} ZIP centroids into ${new URL(url).host} (${skipped} rows skipped).`,
);
