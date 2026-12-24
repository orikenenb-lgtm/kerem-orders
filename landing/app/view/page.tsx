import DeepLink from "../components/DeepLink";
import PublicGate from "../components/PublicGate";
import { getFirstScreen } from "../../lib/publicProducts";

// Public catalog WITHOUT prices — safe to share with anyone.
export default async function PublicViewPage() {
  return (
    <>
      <DeepLink />
      <PublicGate showPrices={false} first={await getFirstScreen()} />
    </>
  );
}
