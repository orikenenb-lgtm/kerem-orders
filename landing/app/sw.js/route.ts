// /kerem-orders/sw.js: the file of the browser's service worker, published as it
// is written. worker.js, or kill.js when ff_service_worker is off: that one
// cleans every phone that still has the worker (docs/ROLLBACK.md).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { featureFlags } from "../../lib/featureFlags";

export const dynamic = "force-static";

export function GET() {
  const here = join(process.cwd(), "app", "sw.js");
  const file = featureFlags.ff_service_worker ? join(here, "worker.js") : join(here, "kill.js");
  return new Response(readFileSync(file, "utf8"), { headers: { "Content-Type": "application/javascript; charset=utf-8" } });
}
