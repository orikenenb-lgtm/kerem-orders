"use client";

import dynamic from "next/dynamic";
import { featureFlags } from "../../lib/featureFlags";
import Catalog from "./Catalog";

// The catalogue from before it lived on the phone, in a file of its own that is
// downloaded only when the flag is off (the pattern of components/HomeGate.tsx).
const LegacyCatalog = dynamic(() => import("./LegacyCatalog"), { loading: () => null });

export default function CatalogPage() {
  return featureFlags.ff_local_catalog ? <Catalog /> : <LegacyCatalog />;
}
