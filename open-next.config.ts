import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import r2IncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/r2-incremental-cache";
import { withRegionalCache } from "@opennextjs/cloudflare/overrides/incremental-cache/regional-cache";
import memoryQueue from "@opennextjs/cloudflare/overrides/queue/memory-queue";

/**
 * ISR for public listing pages (Phase 3c). Rendered pages are stored in R2
 * (binding NEXT_INC_CACHE_R2_BUCKET) and kept in the colo's Cache API (regional cache), so a hit
 * costs almost no Worker CPU (Workers Free: 10 ms). Cache interception serves hits before the Next
 * server is loaded. Time-based revalidation goes through the memory queue, which calls the Worker
 * again via the WORKER_SELF_REFERENCE service binding (see wrangler.jsonc).
 */
export default defineCloudflareConfig({
  incrementalCache: withRegionalCache(r2IncrementalCache, { mode: "long-lived" }),
  queue: memoryQueue,
  enableCacheInterception: true,
});
