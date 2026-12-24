"use client";

import dynamic from "next/dynamic";
import { featureFlags } from "../../lib/featureFlags";
import ProductRoute from "./ProductRoute";

// The product page from before the local catalogue, in a file of its own that is
// downloaded only when the flag is off (the pattern of components/HomeGate.tsx).
const LegacyProduct = dynamic(() => import("./LegacyProduct"), { loading: () => null });

export default function ProductPage() {
  return featureFlags.ff_local_catalog ? <ProductRoute /> : <LegacyProduct />;
}
