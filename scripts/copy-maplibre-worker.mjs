// MapLibre starts its worker from a URL next to its own bundle, which no longer exists once Next
// bundles it. Serve the worker from /public and point MapLibre at it (see search-map.tsx).
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const pkg = require.resolve("maplibre-gl/package.json");
const src = join(dirname(pkg), "dist", "maplibre-gl-worker.mjs");
if (!existsSync(src)) throw new Error(`maplibre worker not found at ${src}`);
mkdirSync("public/maplibre", { recursive: true });
copyFileSync(src, "public/maplibre/maplibre-gl-worker.mjs");
