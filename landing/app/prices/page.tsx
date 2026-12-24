import DeepLink from "../components/DeepLink";
import EarlyPrices from "../components/EarlyPrices";
import PublicGate from "../components/PublicGate";
import { getFirstScreen } from "../../lib/publicProducts";

// Public catalog WITH prices — the owner shares this link deliberately. The HTML
// has the products without them (see lib/publicProducts.ts): a price is always
// asked from the server, or known on this phone from the last visit.
export default async function PublicPricesPage() {
  return (
    <>
      <EarlyPrices />
      <DeepLink />
      <PublicGate showPrices={true} first={await getFirstScreen()} />
    </>
  );
}
