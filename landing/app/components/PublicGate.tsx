"use client";

import dynamic from "next/dynamic";
import type { FirstScreen } from "../../lib/catalogStore";
import { featureFlags } from "../../lib/featureFlags";
import PublicCatalog from "./PublicCatalog";

// The public catalogue from before it lived on the phone, in a file of its own
// that is downloaded only when the flag is off (the pattern of HomeGate.tsx).
const Legacy = dynamic(() => import("./PublicCatalogLegacy"), { loading: () => null });

export default function PublicGate({ showPrices, first }: { showPrices: boolean; first: FirstScreen }) {
  return featureFlags.ff_local_catalog ? <PublicCatalog showPrices={showPrices} first={first} /> : <Legacy showPrices={showPrices} />;
}
