import type { Metadata } from "next";
import HomeGate from "./components/HomeGate";
import SignedInMark from "./components/SignedInMark";
import { getFirstScreen } from "../lib/publicProducts";

// The flag branch lives in HomeGate (a client component): inside a client
// boundary, next/dynamic is a real lazy React.lazy chunk — with ff_new_landing
// on, the legacy chunk (ScrollHero + framer-motion, ~112KB gz of "/" JS) is
// never fetched. From a server component, dynamic() still lands in the page
// manifest and gets preloaded, which kept the old hero in every visitor's
// first load even though only LandingV2 rendered.
export const metadata: Metadata = { alternates: { canonical: "./" } };

export default async function Home() {
  // As many products as the page shows (home/useHomeCatalog.ts), and all categories.
  return (
    <>
      <SignedInMark />
      <HomeGate first={await getFirstScreen(8)} />
    </>
  );
}
